import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../../../jsonl-rpc/timeline-lane'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import { PiRpcTurns } from '../rpc-turns'
import { piRpcFailureFact } from './rpc-prompt-delivery'

// #71448: a `models.json` gateway's own 401 body.
const GATEWAY_401 = '401 {"code":"401","msg":"用户未登录!","data":{"Referer":""}}'
// Pi 1.5.0 error text recorded by QA for a rejected Anthropic credential.
const ANTHROPIC_401 =
  '401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"},"request_id":"req_011Cgmh94VzHrfkrvN866JGF"}'

// Pi b556cfe5: auth/resolve.ts, utils/error-body.ts and api/bedrock-converse-stream.ts.
it.each([
  ANTHROPIC_401,
  '401: Invalid bearer token',
  'OpenAI API error (401): Unauthorized',
  'UnrecognizedClientException: 401: Invalid security token'
])('keeps a provider 401 on a credential Pi saved as notSignedIn: %s', (error) => {
  expect(piRpcFailureFact(error, 'providerResponseFailed')).toEqual({
    kind: 'notSignedIn',
    detail: { text: error, audience: 'log' }
  })
})

it.each([
  'No API key found for the selected model.\n\nUse /login to log into a provider via OAuth or API key.',
  "Authentication failed for anthropic. Run '/login anthropic' to sign in.",
  'OAuth refresh failed for openai-codex: token refresh failed (400): invalid_grant'
])('keeps Pi sign-in failures as notSignedIn: %s', (error) => {
  expect(piRpcFailureFact(error, 'providerResponseFailed').kind).toBe('notSignedIn')
})

it.each([
  '403: Organization policy denies this model',
  'OpenAI API error (503): upstream reported 401',
  'The message mentions 401 but has no status envelope',
  'OAuth refresh failed for openai-codex: 401: network unavailable'
])('keeps non-sign-in provider failures as the fallback: %s', (error) => {
  expect(piRpcFailureFact(error, 'providerRejected').kind).toBe('providerRejected')
})

let accountDir = ''
beforeAll(async () => {
  accountDir = await mkdtemp(join(tmpdir(), 'pi-auth-'))
  await writeFile(join(accountDir, 'auth.json'), '{"anthropic":{"type":"oauth"}}')
})
afterAll(() => rm(accountDir, { recursive: true, force: true }))

async function failedTurn(provider: string, errorMessage: string) {
  const events: ProviderTimelineEvent[] = []
  const lane = new JsonlRpcTimelineLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    agent: 'pi',
    generation: 'g',
    namespace: 'chat',
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  vi.spyOn(lane, 'apply').mockImplementation((batch) => void events.push(...batch))
  const { promise: idle, resolve } = Promise.withResolvers<void>()
  const turns = new PiRpcTurns({
    lane,
    generation: 'g',
    send: async () => {},
    request: async () => ({ sessionFile: '/s.jsonl', isStreaming: false, isCompacting: false }),
    settled: () => {},
    idle: resolve,
    showsIdleRow: () => true,
    failed: (error) => {
      throw error
    },
    accountDir
  })
  turns.receive({ type: 'agent_start' })
  turns.receive({
    type: 'message_end',
    message: { role: 'assistant', content: [], stopReason: 'error', errorMessage, provider }
  })
  turns.receive({ type: 'agent_settled' })
  await idle
  return events.flatMap((event) =>
    event.type === 'item.close' && event.body.kind === 'status' ? [event.body.failure] : []
  )
}

it("asks for Pi sign-in only when the 401's provider has a credential Pi saved", async () => {
  expect(await failedTurn('anthropic', ANTHROPIC_401)).toEqual([
    { kind: 'notSignedIn', detail: { text: ANTHROPIC_401, audience: 'log' } }
  ])
  expect(await failedTurn('cc-switch-scnet-api', GATEWAY_401)).toEqual([
    { kind: 'providerResponseFailed', detail: { text: GATEWAY_401, audience: 'person' } }
  ])
})
