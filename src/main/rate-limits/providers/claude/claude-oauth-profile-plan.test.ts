import { beforeEach, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())
vi.mock('./claude-oauth-usage-request', () => ({ requestClaudeOAuthEndpoint: request }))

import {
  claudeProfilePlanLookupsForTest,
  clearClaudeProfilePlanCacheForTest,
  readClaudeProfilePlanType
} from './claude-oauth-profile-plan'

const profile = (organization_type: string, rate_limit_tier: string) =>
  new Response(JSON.stringify({ organization: { organization_type, rate_limit_tier } }))

beforeEach(() => {
  request.mockReset()
  clearClaudeProfilePlanCacheForTest()
})

it('answers from the credential until a background lookup fills the cache, with one lookup per token', async () => {
  request.mockImplementation(async () => profile('claude_max', 'default_claude_max_5x'))
  expect(readClaudeProfilePlanType('token-a')).toBeUndefined()
  expect(readClaudeProfilePlanType('token-a')).toBeUndefined()
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-a')).toBe('max_5x')
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0][2]).toMatchObject({ skipProxyBackoff: true })
})

it('ignores unrecognised plans and failures, and retries a failure only after a pause', async () => {
  request.mockImplementation(async () => profile('claude_unknown', 'default_claude_ai'))
  readClaudeProfilePlanType('token-b')
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-b')).toBeUndefined()
  request.mockRejectedValue(new Error('offline'))
  readClaudeProfilePlanType('token-c')
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-c')).toBeUndefined()
  expect(request).toHaveBeenCalledTimes(2)
})

it('cancels the body of a non-OK profile response', async () => {
  const response = new Response('denied', { status: 429 })
  const cancel = vi.spyOn(response.body!, 'cancel')
  request.mockResolvedValue(response)
  readClaudeProfilePlanType('token-d')
  await claudeProfilePlanLookupsForTest()
  expect(cancel).toHaveBeenCalled()
})

it('skips an unsettled proxy without a retry pause and never prepares the proxy', async () => {
  request.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'ProxyNotSettledError' }))
  readClaudeProfilePlanType('token-e')
  await claudeProfilePlanLookupsForTest()
  request.mockImplementation(async () => profile('claude_pro', 'default_claude_ai'))
  readClaudeProfilePlanType('token-e')
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-e')).toBe('pro')
  expect(request.mock.calls[0][2]).toMatchObject({ requireSettledProxy: true })
})

it('lets a bare Max profile replace a stale plan but keep a Max tier the credential names', async () => {
  request.mockImplementation(async () => profile('claude_max', ''))
  readClaudeProfilePlanType('token-f')
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-f', undefined, 'pro')).toBe('max')
  expect(readClaudeProfilePlanType('token-f', undefined, undefined)).toBe('max')
  expect(readClaudeProfilePlanType('token-f', undefined, 'max_20x')).toBe('max_20x')
})

it('does not send when the refresh that started the lookup is already cancelled', async () => {
  const controller = new AbortController()
  request.mockImplementation(async (_url, _token, options) => {
    controller.abort()
    if (options.shouldAbortBeforeSend()) {
      throw new DOMException('Request aborted before send', 'AbortError')
    }
    return profile('claude_pro', 'default_claude_ai')
  })
  readClaudeProfilePlanType('token-g', undefined, undefined, controller.signal)
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-g')).toBeUndefined()
  // A cancelled refresh is not a failure, so the next poll retries without the pause.
  request.mockImplementation(async () => profile('claude_pro', 'default_claude_ai'))
  readClaudeProfilePlanType('token-g')
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-g')).toBe('pro')
})

it('does not send while the caller holds the lookup back, and retries without a pause', async () => {
  let held = true
  const send = vi.fn()
  request.mockImplementation(async (_url, _token, options) => {
    if (options.shouldAbortBeforeSend()) {
      throw new DOMException('Request aborted before send', 'AbortError')
    }
    send()
    return profile('claude_pro', 'default_claude_ai')
  })
  readClaudeProfilePlanType('token-h', undefined, undefined, undefined, () => held)
  await claudeProfilePlanLookupsForTest()
  expect(send).not.toHaveBeenCalled()
  held = false
  readClaudeProfilePlanType('token-h', undefined, undefined, undefined, () => held)
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-h')).toBe('pro')
})
