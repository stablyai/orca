import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { piTurnEndEvents } from '../relay/pi-relay-reattach'
import { PiRpcTurnFailure } from './rpc-assistant-failure'
import { piRpcFailureFact } from './rpc-provider-failure'

let accountDir = ''
beforeAll(async () => {
  accountDir = await mkdtemp(join(tmpdir(), 'pi-auth-'))
  await writeFile(join(accountDir, 'auth.json'), '{"anthropic":{"type":"oauth"}}')
})
afterAll(() => rm(accountDir, { recursive: true, force: true }))

const ARK_QUOTA =
  '429: {"code":"AccountQuotaExceeded","message":"You have exceeded the 5-hour usage quota. It will reset at 2026-12-22 13:52:39 +0800 CST. We recommend upgrading your plan for more quota, or waiting for the reset. Request id: req-1","param":"","type":"TooManyRequests"}'

const QUOTA_NOW = new Date('2026-12-22T02:26:15.000Z')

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

it('preserves external-credential 401 classification and pending lookup across auto_retry_end', async () => {
  const gateway401 = '401 {"code":"401","msg":"Invalid gateway token"}'
  const anthropic401 =
    '401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"}}'

  const external = new PiRpcTurnFailure()
  external.fromAssistant(
    {
      role: 'assistant',
      content: [],
      stopReason: 'error',
      errorMessage: gateway401,
      provider: 'cc-switch-scnet-api',
      model: 'org/flash'
    },
    accountDir,
    false
  )
  const pending = external.pending
  expect(pending).toBeDefined()
  external.fromRetryEnd({ type: 'auto_retry_end', success: false, finalError: gateway401 }, false)
  expect(external.pending).toBe(pending)
  await external.pending
  expect(external.current).toEqual({
    kind: 'providerResponseFailed',
    failedModel: 'cc-switch-scnet-api/org/flash',
    detail: { text: gateway401, audience: 'person' }
  })

  // Older clients compare the whole failure. An extra key loses the original diagnostic.
  const [event] = piTurnEndEvents('retry', false, external.current)
  if (event?.type !== 'item.close' || event.body.kind !== 'status') {
    throw new Error('Expected a failed reply notice')
  }
  expect(event.body.failedModel).toBe('cc-switch-scnet-api/org/flash')
  expect(event.body.failure).toEqual({
    kind: 'providerResponseFailed',
    detail: { text: gateway401, audience: 'person' }
  })

  const saved = new PiRpcTurnFailure()
  saved.fromAssistant(
    {
      role: 'assistant',
      content: [],
      stopReason: 'error',
      errorMessage: anthropic401,
      provider: 'anthropic'
    },
    accountDir,
    false
  )
  saved.fromRetryEnd({ type: 'auto_retry_end', success: false, finalError: anthropic401 }, false)
  await saved.pending
  expect(saved.current).toEqual({
    kind: 'notSignedIn',
    detail: { text: anthropic401, audience: 'log' }
  })
})
