import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../../../jsonl-rpc/timeline-lane'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import { PiRpcTurns } from '../rpc-turns'
import { piRpcRetryFailure } from '../rpc-retry-activity'
import { piRpcFailureFact } from './rpc-provider-failure'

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

const ARK_QUOTA =
  '429: {"code":"AccountQuotaExceeded","message":"You have exceeded the 5-hour usage quota. It will reset at 2026-12-22 13:52:39 +0800 CST. We recommend upgrading your plan for more quota, or waiting for the reset. Request id: req-1","param":"","type":"TooManyRequests"}'

const QUOTA_NOW = new Date('2026-12-22T02:26:15.000Z')

it('maps Pi provider quota exhaustion and auto-retry failure to usageLimitReached with reset time', () => {
  vi.useFakeTimers()
  vi.setSystemTime(QUOTA_NOW)
  try {
    const expected = {
      kind: 'usageLimitReached' as const,
      detail: { text: ARK_QUOTA, audience: 'person' as const },
      usageLimit: { resetsAt: Date.parse('2026-12-22T05:52:39.000Z') }
    }
    expect(piRpcFailureFact(ARK_QUOTA, 'providerResponseFailed')).toEqual(expected)
    expect(
      piRpcRetryFailure({ type: 'auto_retry_end', success: false, finalError: ARK_QUOTA })
    ).toEqual(expected)
    expect(piRpcRetryFailure({ type: 'auto_retry_end', success: false }, expected)).toEqual(
      expected
    )
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  [
    '429: {"error":{"message":"You exceeded your quota. It resets at 2026-12-22T05:52:39.999Z"}}',
    Date.parse('2026-12-22T05:52:39.999Z')
  ],
  [
    '429: {"error":{"message":"You exceeded your quota. It resets at 2026-12-22T05:52:39.123456Z"}}',
    Date.parse('2026-12-22T05:52:39.124Z')
  ],
  [
    '429: {"error":{"message":"You exceeded your quota. It resets at 2026-12-22 13:52 +0800 CST."}}',
    Date.parse('2026-12-22T05:53:00.000Z')
  ],
  [
    '429: {"error":{"type":"usage_limit_reached","message":"Try again after 2026-12-22 05:52:39 UTC."}}',
    Date.parse('2026-12-22T05:52:39.000Z')
  ],
  [
    'AccountQuotaExceeded: quota exceeded; resets at 2026-12-22 00:52:39 -05:00.',
    Date.parse('2026-12-22T05:52:39.000Z')
  ],
  [
    'You have hit your ChatGPT usage limit (plus plan). Try again in ~158 min.',
    QUOTA_NOW.getTime() + 158 * 60_000
  ],
  [
    '429: {"error":{"message":"You exceeded your current quota. Please retry in 56.5s"}}',
    QUOTA_NOW.getTime() + 56_500
  ],
  [
    '429: AccountQuotaExceeded; reset at 2026-12-22T02:00:00Z; retry in 56.5s',
    QUOTA_NOW.getTime() + 56_500
  ],
  [
    '429: AccountQuotaExceeded; reset at 2026-12-22T02:00:00Z; retry at 2026-12-22T05:52:39Z',
    Date.parse('2026-12-22T05:52:39.000Z')
  ]
])('parses Pi quota wordings and absolute or relative reset times: %s', (error, resetsAt) => {
  vi.useFakeTimers()
  vi.setSystemTime(QUOTA_NOW)
  try {
    expect(piRpcFailureFact(error, 'providerResponseFailed')).toEqual({
      kind: 'usageLimitReached',
      detail: { text: error, audience: 'person' },
      usageLimit: { resetsAt }
    })
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  '402: {"message":"This request requires more credits, or fewer max_tokens."}',
  '402: {"code":"AccountQuotaExceeded","message":"Payment required. It will reset at 2026-12-22 13:52:39 +0800 CST."}',
  '403: {"code":"AccountQuotaExceeded","message":"Forbidden"}',
  '429: {"error":{"code":"insufficient_quota","message":"You exceeded your current quota, please check your plan and billing details."}}',
  '429 OpenAI: You exceeded your current quota, insufficient_quota, please add or update your payment method to continue',
  '429: {"message":"Too Many Requests"}',
  '429: {"message":"Rate limit exceeded. Retry at 2026-12-22T05:52:39Z"}',
  'OAuth refresh failed for ark: 429: {"code":"AccountQuotaExceeded","message":"It will reset at 2026-12-22 13:52:39 +0800 CST"}'
])(
  'keeps billing refusals, non-429, ordinary 429, and OAuth refresh failures as providerResponseFailed: %s',
  (error) => {
    vi.useFakeTimers()
    vi.setSystemTime(QUOTA_NOW)
    try {
      expect(piRpcFailureFact(error, 'providerResponseFailed').kind).toBe('providerResponseFailed')
    } finally {
      vi.useRealTimers()
    }
  }
)

it.each([
  '429: {"code":"AccountQuotaExceeded","message":"You have exceeded the 5-hour usage quota."}',
  '429: {"code":"AccountQuotaExceeded","message":"It will reset at 2026-13-40 29:00:00 +0800 CST."}',
  '429: {"code":"AccountQuotaExceeded","message":"It will reset at 2026-12-22 10:00:00 +0800 CST."}',
  '429: {"code":"AccountQuotaExceeded","message":"It will reset at 2026-12-22T05:52:39Z+08:00."}',
  '429: {"code":"AccountQuotaExceeded","message":"It will reset at 2026-12-22 13:52:39 +08:000."}',
  '429: {"code":"AccountQuotaExceeded","message":"It will reset at 2026-12-22T05:52.500Z."}',
  '429: {"code":"AccountQuotaExceeded","message":"It will reset at 2027-02-01T05:52:39Z."}'
])('omits resetsAt when a Pi quota error lacks a valid future reset time: %s', (error) => {
  vi.useFakeTimers()
  vi.setSystemTime(QUOTA_NOW)
  try {
    const failure = piRpcFailureFact(error, 'providerResponseFailed')
    expect(failure.kind).toBe('usageLimitReached')
    expect(failure.usageLimit).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('anchors relative Pi quota waits to relativeFrom and rejects stale, null, or future anchors', () => {
  vi.useFakeTimers()
  vi.setSystemTime(QUOTA_NOW)
  try {
    const rel = 'You have hit your ChatGPT usage limit (plus plan). Try again in ~30 min.'
    const tenMinAgo = QUOTA_NOW.getTime() - 10 * 60_000
    expect(piRpcFailureFact(rel, 'providerResponseFailed', false, tenMinAgo)).toEqual({
      kind: 'usageLimitReached',
      detail: { text: rel, audience: 'person' },
      usageLimit: { resetsAt: tenMinAgo + 30 * 60_000 }
    })
    for (const anchor of [QUOTA_NOW.getTime() - 45 * 60_000, null, QUOTA_NOW.getTime() + 60_000]) {
      const failure = piRpcFailureFact(rel, 'providerResponseFailed', false, anchor)
      expect(failure.kind).toBe('usageLimitReached')
      expect(failure.usageLimit).toBeUndefined()
    }
    expect(piRpcFailureFact(ARK_QUOTA, 'providerResponseFailed', false, null)).toEqual({
      kind: 'usageLimitReached',
      detail: { text: ARK_QUOTA, audience: 'person' },
      usageLimit: { resetsAt: Date.parse('2026-12-22T05:52:39.000Z') }
    })
  } finally {
    vi.useRealTimers()
  }
})
