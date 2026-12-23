import { strict as assert } from 'assert';
import fetchMock from 'fetch-mock';
import {
  AiAnswersResponse,
  executeAiAnswersNonStreamingFetch,
  executeAiAnswersStreamingFetch
} from '../src/ai-answers-api';

const HOST = 'api.addsearch.com';
const SITEKEY = 'test-sitekey';
const URL = `https://${HOST}/v2/indices/${SITEKEY}/conversations`;
const QUOTA_MESSAGE = 'The index is out of AI Answers quota.';

type MockedResponse = Parameters<typeof fetchMock.post>[1];
type Execute = typeof executeAiAnswersStreamingFetch;

const jsonError = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) });

// Resolves with the callback's final response: streaming calls it several times.
const ask = (execute: Execute, response: MockedResponse): Promise<AiAnswersResponse> => {
  fetchMock.post(URL, response);
  return new Promise((resolve) =>
    execute(HOST, SITEKEY, null, (res) => {
      const answer = res as AiAnswersResponse;
      if (answer.is_streaming_complete !== false) resolve(answer);
    })
  );
};

describe('ai-answers-api', () => {
  const originalConsoleError = console.error;

  beforeEach(() => {
    fetchMock.mockGlobal();
    console.error = () => {};
  });

  afterEach(() => {
    fetchMock.removeRoutes().clearHistory().unmockGlobal();
    console.error = originalConsoleError;
  });

  const modes: Array<{ mode: string; execute: Execute; fallback: string }> = [
    {
      mode: 'streaming',
      execute: executeAiAnswersStreamingFetch,
      fallback: 'Streaming request failed: '
    },
    {
      mode: 'non-streaming',
      execute: executeAiAnswersNonStreamingFetch,
      fallback: 'invalid server response'
    }
  ];

  modes.forEach(({ mode, execute, fallback }) => {
    describe(mode, () => {
      const rejections: Array<[number, string]> = [
        [403, QUOTA_MESSAGE],
        [400, 'The filter is invalid.']
      ];

      rejections.forEach(([status, message]) => {
        it(`passes on the status and message of a ${status}`, async () => {
          const res = await ask(execute, jsonError(status, { errors: [message], status }));
          assert.deepEqual(res.error, { response: status, message });
          assert.equal(res.is_streaming_complete, true);
        });
      });

      const failures: Array<[string, MockedResponse]> = [
        ['a plain-text 500', { status: 500, body: 'Streaming query has failed.' }],
        ['a 5xx carrying errors', jsonError(503, { errors: ['internal detail'] })],
        ['a 4xx with empty errors', jsonError(400, { errors: [] })],
        ['a 4xx without errors', jsonError(400, { status: 400 })],
        ['a non-JSON 4xx', { status: 403, body: '<html>Forbidden</html>' }],
        ['a network error', { throws: new TypeError('Failed to fetch') }]
      ];

      // Consumers treat a 4xx `response` as "message is safe to show".
      failures.forEach(([name, response]) => {
        it(`keeps the generic 500 error for ${name}`, async () => {
          const { error } = await ask(execute, response);
          assert.equal(error?.response, 500);
          assert.ok(error?.message.startsWith(fallback));
          assert.ok(!error?.message.includes('internal detail'));
        });
      });
    });
  });

  it('returns the streamed answer without an error', async () => {
    const events = [
      { type: 'metadata', conversation_id: 'c1' },
      { type: 'token', content: 'Hello ' },
      { type: 'token', content: 'world' },
      { type: 'done' }
    ];
    const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
    const res = await ask(executeAiAnswersStreamingFetch, { status: 200, body });
    assert.equal(res.answer, 'Hello world');
    assert.equal(res.error, undefined);
  });

  it('returns the non-streamed answer without an error', async () => {
    const response = { conversation_id: 'c1', answer: 'Hello world', sources: [] };
    const res = await ask(executeAiAnswersNonStreamingFetch, {
      status: 200,
      body: { response, errors: [], status: 200 }
    });
    assert.equal(res.answer, 'Hello world');
    assert.equal(res.error, undefined);
  });
});
