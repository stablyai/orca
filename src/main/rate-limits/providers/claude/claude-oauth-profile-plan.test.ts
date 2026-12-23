import { beforeEach, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())
vi.mock('./claude-oauth-usage-request', () => ({
  PROXY_NOT_SETTLED: 'ProxyNotSettledError',
  requestClaudeOAuthEndpoint: request
}))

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
  // Each token is confirmed with the credential it is read with: a credential that names another
  // plan than at confirmation is a plan change, which shows the credential's plan instead.
  readClaudeProfilePlanType('token-f1', undefined, 'pro')
  readClaudeProfilePlanType('token-f2', undefined, undefined)
  readClaudeProfilePlanType('token-f3', undefined, 'max_20x')
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-f1', undefined, 'pro')).toBe('max')
  expect(readClaudeProfilePlanType('token-f2', undefined, undefined)).toBe('max')
  expect(readClaudeProfilePlanType('token-f3', undefined, 'max_20x')).toBe('max_20x')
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

it('keeps the confirmed plan past a day while one background lookup refreshes it', async () => {
  vi.useFakeTimers()
  try {
    request.mockImplementation(async () => profile('claude_pro', 'default_claude_ai'))
    readClaudeProfilePlanType('token-i')
    await claudeProfilePlanLookupsForTest()
    expect(readClaudeProfilePlanType('token-i')).toBe('pro')
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1)
    request.mockImplementation(async () => profile('claude_max', 'default_claude_max_5x'))
    expect(readClaudeProfilePlanType('token-i')).toBe('pro')
    expect(readClaudeProfilePlanType('token-i')).toBe('pro')
    expect(request).toHaveBeenCalledTimes(2)
    await claudeProfilePlanLookupsForTest()
    expect(readClaudeProfilePlanType('token-i')).toBe('max_5x')
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps the confirmed plan through failed refreshes and their retry pause', async () => {
  vi.useFakeTimers()
  try {
    request.mockImplementation(async () => profile('claude_team', 'default_claude_ai'))
    readClaudeProfilePlanType('token-j')
    await claudeProfilePlanLookupsForTest()
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1)
    request.mockRejectedValue(new Error('offline'))
    expect(readClaudeProfilePlanType('token-j')).toBe('team')
    await claudeProfilePlanLookupsForTest()
    expect(readClaudeProfilePlanType('token-j')).toBe('team')
    expect(request).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(10 * 60 * 1000 + 1)
    expect(readClaudeProfilePlanType('token-j')).toBe('team')
    await claudeProfilePlanLookupsForTest()
    expect(readClaudeProfilePlanType('token-j')).toBe('team')
    expect(request).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})

it('waits out a rate limit’s Retry-After when it is longer than the retry pause', async () => {
  vi.useFakeTimers()
  try {
    request.mockImplementation(
      async () => new Response('slow down', { status: 429, headers: { 'retry-after': '3600' } })
    )
    readClaudeProfilePlanType('token-ad')
    await claudeProfilePlanLookupsForTest()
    expect(request).toHaveBeenCalledTimes(1)
    // Past the usual pause but within the hour the server asked for: nothing is sent.
    vi.advanceTimersByTime(10 * 60 * 1000 + 1)
    readClaudeProfilePlanType('token-ad')
    expect(request).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(50 * 60 * 1000)
    readClaudeProfilePlanType('token-ad')
    expect(request).toHaveBeenCalledTimes(2)
    await claudeProfilePlanLookupsForTest()
  } finally {
    vi.useRealTimers()
  }
})

it("carries the plan to a refreshed access token of the same login, never to another login's token", async () => {
  request.mockImplementation(async () => profile('claude_max', 'default_claude_max_20x'))
  // The credential still names the plan it named when the profile answered.
  readClaudeProfilePlanType('token-k', undefined, 'pro', undefined, undefined, 'refresh-a')
  await claudeProfilePlanLookupsForTest()
  request.mockReset()
  request.mockImplementation(async () => profile('claude_pro', 'default_claude_ai'))
  // Same refresh token: the confirmed plan shows at once and the new token is still looked up.
  expect(
    readClaudeProfilePlanType('token-l', undefined, 'pro', undefined, undefined, 'refresh-a')
  ).toBe('max_20x')
  expect(request).toHaveBeenCalledTimes(1)
  // Another login, or a credential without a refresh token, never sees the earlier plan.
  expect(
    readClaudeProfilePlanType('token-m', undefined, 'pro', undefined, undefined, 'refresh-b')
  ).toBeUndefined()
  expect(readClaudeProfilePlanType('token-n', undefined, 'pro')).toBeUndefined()
  await claudeProfilePlanLookupsForTest()
  // The new token's own answer replaces the carried plan.
  expect(
    readClaudeProfilePlanType('token-l', undefined, 'pro', undefined, undefined, 'refresh-a')
  ).toBe('pro')
  expect(request).toHaveBeenCalledTimes(3)
})

it('drops the confirmed plan when the profile answers with a plan it does not know', async () => {
  vi.useFakeTimers()
  try {
    request.mockImplementation(async () => profile('claude_pro', 'default_claude_ai'))
    readClaudeProfilePlanType('token-o', undefined, 'pro', undefined, undefined, 'refresh-c')
    await claudeProfilePlanLookupsForTest()
    expect(readClaudeProfilePlanType('token-o', undefined, 'pro')).toBe('pro')
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1)
    request.mockImplementation(async () => profile('claude_free', 'default_claude_ai'))
    expect(
      readClaudeProfilePlanType('token-o', undefined, 'pro', undefined, undefined, 'refresh-c')
    ).toBe('pro')
    await claudeProfilePlanLookupsForTest()
    // The answer came: neither this token nor its login keeps the old plan; the credential's shows.
    expect(readClaudeProfilePlanType('token-o', undefined, 'pro')).toBeUndefined()
    expect(
      readClaudeProfilePlanType('token-p', undefined, 'pro', undefined, undefined, 'refresh-c')
    ).toBeUndefined()
    await claudeProfilePlanLookupsForTest()
    // It is asked again only after the pause, as after a failure.
    request.mockClear()
    expect(readClaudeProfilePlanType('token-o', undefined, 'pro')).toBeUndefined()
    expect(request).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  ['a network error', () => Promise.reject(new Error('offline'))],
  ['a non-OK answer', async () => new Response('denied', { status: 503 })]
])('keeps the confirmed plan past a day through %s', async (_, answer) => {
  vi.useFakeTimers()
  try {
    request.mockImplementation(async () => profile('claude_team', 'default_claude_ai'))
    readClaudeProfilePlanType('token-q', undefined, 'team', undefined, undefined, 'refresh-d')
    await claudeProfilePlanLookupsForTest()
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1)
    request.mockImplementation(answer)
    expect(readClaudeProfilePlanType('token-q', undefined, 'team')).toBe('team')
    await claudeProfilePlanLookupsForTest()
    expect(readClaudeProfilePlanType('token-q', undefined, 'team')).toBe('team')
    expect(
      readClaudeProfilePlanType('token-r', undefined, 'team', undefined, undefined, 'refresh-d')
    ).toBe('team')
  } finally {
    vi.useRealTimers()
  }
})

it('shows the credential’s plan once it names another plan than at confirmation', async () => {
  vi.useFakeTimers()
  try {
    request.mockImplementation(async () => profile('claude_max', 'default_claude_max_20x'))
    readClaudeProfilePlanType('token-s', undefined, 'max_20x', undefined, undefined, 'refresh-e')
    await claudeProfilePlanLookupsForTest()
    // The next lookups wait (a failure's pause), so only the credential can tell of the change.
    request.mockReset()
    request.mockRejectedValue(new Error('offline'))
    // A refreshed token of the same login: carried only while the credential names the same plan.
    expect(
      readClaudeProfilePlanType('token-t', undefined, 'max_20x', undefined, undefined, 'refresh-e')
    ).toBe('max_20x')
    expect(
      readClaudeProfilePlanType('token-u', undefined, 'pro', undefined, undefined, 'refresh-e')
    ).toBeUndefined()
    await claudeProfilePlanLookupsForTest()
    // The new lookup still runs for that token.
    expect(request).toHaveBeenCalledTimes(2)
    // Past a day, the token's own plan is kept the same way.
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1)
    expect(readClaudeProfilePlanType('token-s', undefined, 'pro')).toBeUndefined()
    await claudeProfilePlanLookupsForTest()
    expect(request).toHaveBeenCalledTimes(3)
    expect(readClaudeProfilePlanType('token-s', undefined, 'pro')).toBeUndefined()
    expect(readClaudeProfilePlanType('token-s', undefined, 'max_20x')).toBe('max_20x')
    // Once a lookup confirms the new plan, it shows with the credential that names it.
    request.mockImplementation(async () => profile('claude_pro', 'default_claude_ai'))
    vi.advanceTimersByTime(10 * 60 * 1000 + 1)
    readClaudeProfilePlanType('token-s', undefined, 'pro')
    await claudeProfilePlanLookupsForTest()
    expect(readClaudeProfilePlanType('token-s', undefined, 'pro')).toBe('pro')
  } finally {
    vi.useRealTimers()
  }
})

it("keeps the login's newer answer when an older token's lookup ends later", async () => {
  const answers = new Map<string, (response: Response | Error) => void>()
  request.mockImplementation(async (_url, token: string, options) => {
    if (options.shouldAbortBeforeSend()) {
      throw new DOMException('Request aborted before send', 'AbortError')
    }
    return new Promise<Response>((resolve, reject) =>
      answers.set(token, (answer) => (answer instanceof Error ? reject(answer) : resolve(answer)))
    )
  })
  const login = (token: string, refreshTokenHash: string) =>
    readClaudeProfilePlanType(token, undefined, undefined, undefined, undefined, refreshTokenHash)
  // A held-back lookup writes nothing, so only the login's record can answer.
  const loginPlan = (refreshTokenHash: string) =>
    readClaudeProfilePlanType(
      'token-probe',
      undefined,
      undefined,
      undefined,
      () => true,
      refreshTokenHash
    )
  // The newer token's own record shows its answer has been remembered.
  const answerFirst = async (token: string, answer: Response) => {
    answers.get(token)!(answer)
    await vi.waitFor(() => expect(readClaudeProfilePlanType(token)).toBe('max_20x'))
  }
  const answerLast = async (token: string, answer: Response) => {
    answers.get(token)!(answer)
    await claudeProfilePlanLookupsForTest()
  }
  // The newer token answers first; the older one ends later with another plan.
  login('token-v1', 'refresh-f')
  login('token-v2', 'refresh-f')
  await answerFirst('token-v2', profile('claude_max', 'default_claude_max_20x'))
  await answerLast('token-v1', profile('claude_pro', 'default_claude_ai'))
  expect(loginPlan('refresh-f')).toBe('max_20x')
  // The late lookup still updates its own token's record.
  expect(readClaudeProfilePlanType('token-v1')).toBe('pro')
  // A late answer with a plan it does not know does not drop the login's newer plan either.
  login('token-w1', 'refresh-g')
  login('token-w2', 'refresh-g')
  await answerFirst('token-w2', profile('claude_max', 'default_claude_max_20x'))
  await answerLast('token-w1', profile('claude_free', 'default_claude_ai'))
  expect(loginPlan('refresh-g')).toBe('max_20x')
  // A newer lookup that fails does not hold back the older lookup's answer.
  login('token-x1', 'refresh-h')
  login('token-x2', 'refresh-h')
  answers.get('token-x2')!(new Error('offline'))
  await answerLast('token-x1', profile('claude_pro', 'default_claude_ai'))
  expect(loginPlan('refresh-h')).toBe('pro')
})

it('updates a remembered login at capacity without evicting another, and moves it to the newest', async () => {
  request.mockImplementation(async (_url, token: string, options) => {
    if (options.shouldAbortBeforeSend()) {
      throw new DOMException('Request aborted before send', 'AbortError')
    }
    return token === 'token-updated'
      ? profile('claude_max', 'default_claude_max_5x')
      : profile('claude_pro', 'default_claude_ai')
  })
  const remember = async (token: string, refreshTokenHash: string) => {
    readClaudeProfilePlanType(token, undefined, undefined, undefined, undefined, refreshTokenHash)
    await claudeProfilePlanLookupsForTest()
  }
  const loginPlan = (refreshTokenHash: string) =>
    readClaudeProfilePlanType(
      'token-probe',
      undefined,
      undefined,
      undefined,
      () => true,
      refreshTokenHash
    )
  for (let i = 0; i < 64; i += 1) {
    await remember(`token-cap-${i}`, `refresh-cap-${i}`)
  }
  // A refreshed access token of an existing login updates that login's record.
  await remember('token-updated', 'refresh-cap-1')
  expect(loginPlan('refresh-cap-1')).toBe('max_5x')
  expect(loginPlan('refresh-cap-0')).toBe('pro')
  // New logins evict the oldest records, never the one just updated.
  await remember('token-cap-64', 'refresh-cap-64')
  await remember('token-cap-65', 'refresh-cap-65')
  expect(loginPlan('refresh-cap-0')).toBeUndefined()
  expect(loginPlan('refresh-cap-2')).toBeUndefined()
  expect(loginPlan('refresh-cap-1')).toBe('max_5x')
  expect(loginPlan('refresh-cap-3')).toBe('pro')
})

it('treats a bare Max credential and a Max tier as one plan, but two tiers or two plans as different', async () => {
  request.mockImplementation(async () => profile('claude_max', 'default_claude_max_20x'))
  readClaudeProfilePlanType('token-y1', undefined, 'max_20x', undefined, undefined, 'refresh-i')
  await claudeProfilePlanLookupsForTest()
  request.mockImplementation(async () => profile('claude_max', 'default_claude_max_5x'))
  readClaudeProfilePlanType('token-z1', undefined, 'max_5x', undefined, undefined, 'refresh-j')
  await claudeProfilePlanLookupsForTest()
  request.mockReset()
  request.mockRejectedValue(new Error('offline'))
  // The credential dropped only the tier: the confirmed name stays.
  expect(
    readClaudeProfilePlanType('token-y2', undefined, 'max', undefined, undefined, 'refresh-i')
  ).toBe('max_20x')
  // Another tier, or another plan, is a plan change: the credential's plan shows.
  expect(
    readClaudeProfilePlanType('token-z2', undefined, 'max_20x', undefined, undefined, 'refresh-j')
  ).toBeUndefined()
  expect(
    readClaudeProfilePlanType('token-y3', undefined, 'pro', undefined, undefined, 'refresh-i')
  ).toBeUndefined()
  await claudeProfilePlanLookupsForTest()
})

it('keeps a tier confirmed beside a bare Max credential only until the credential names a tier', async () => {
  request.mockImplementation(async () => profile('claude_max', 'default_claude_max_20x'))
  readClaudeProfilePlanType('token-aa1', undefined, 'max', undefined, undefined, 'refresh-k')
  await claudeProfilePlanLookupsForTest()
  request.mockReset()
  request.mockRejectedValue(new Error('offline'))
  // A refreshed token of the login: the credential's own tier wins over the confirmed one.
  expect(
    readClaudeProfilePlanType('token-aa2', undefined, 'max_5x', undefined, undefined, 'refresh-k')
  ).toBeUndefined()
  expect(
    readClaudeProfilePlanType('token-aa3', undefined, 'max', undefined, undefined, 'refresh-k')
  ).toBe('max_20x')
  // The token's own plan, within the day, the same way.
  expect(readClaudeProfilePlanType('token-aa1', undefined, 'max_5x')).toBeUndefined()
  await claudeProfilePlanLookupsForTest()
  expect(readClaudeProfilePlanType('token-aa1', undefined, 'max')).toBe('max_20x')
})

it('looks a token up again within the day once its credential names another plan, one lookup at a time', async () => {
  vi.useFakeTimers()
  try {
    request.mockImplementation(async () => profile('claude_max', 'default_claude_max_20x'))
    readClaudeProfilePlanType('token-ab', undefined, 'pro')
    await claudeProfilePlanLookupsForTest()
    // The credential still names the plan it named at confirmation: the profile's shows, no lookup.
    expect(readClaudeProfilePlanType('token-ab', undefined, 'pro')).toBe('max_20x')
    expect(request).toHaveBeenCalledTimes(1)
    // It names another plan: the credential's shows, and one lookup runs at once.
    request.mockImplementation(async () => profile('claude_team', 'default_claude_ai'))
    expect(readClaudeProfilePlanType('token-ab', undefined, 'team')).toBeUndefined()
    expect(readClaudeProfilePlanType('token-ab', undefined, 'team')).toBeUndefined()
    expect(request).toHaveBeenCalledTimes(2)
    await claudeProfilePlanLookupsForTest()
    expect(readClaudeProfilePlanType('token-ab', undefined, 'team')).toBe('team')
    expect(request).toHaveBeenCalledTimes(2)
    // A lookup that fails is asked again only after the pause.
    request.mockRejectedValue(new Error('offline'))
    expect(readClaudeProfilePlanType('token-ab', undefined, 'pro')).toBeUndefined()
    await claudeProfilePlanLookupsForTest()
    expect(readClaudeProfilePlanType('token-ab', undefined, 'pro')).toBeUndefined()
    expect(request).toHaveBeenCalledTimes(3)
    vi.advanceTimersByTime(10 * 60 * 1000 + 1)
    readClaudeProfilePlanType('token-ab', undefined, 'pro')
    expect(request).toHaveBeenCalledTimes(4)
    await claudeProfilePlanLookupsForTest()
  } finally {
    vi.useRealTimers()
  }
})

it("does not let a skipped lookup take the login's turn", async () => {
  const answers = new Map<string, (response: Response) => void>()
  request.mockImplementation(async (_url, token: string, options) => {
    if (options.shouldAbortBeforeSend()) {
      throw new DOMException('Request aborted before send', 'AbortError')
    }
    return new Promise<Response>((resolve) => answers.set(token, resolve))
  })
  readClaudeProfilePlanType('token-ac1', undefined, undefined, undefined, undefined, 'refresh-l')
  // A newer lookup of the same login, held back: it sends nothing and answers nothing.
  readClaudeProfilePlanType('token-ac2', undefined, undefined, undefined, () => true, 'refresh-l')
  await vi.waitFor(() => expect(answers.has('token-ac1')).toBe(true))
  answers.get('token-ac1')!(profile('claude_pro', 'default_claude_ai'))
  await claudeProfilePlanLookupsForTest()
  expect(answers.has('token-ac2')).toBe(false)
  // So the older lookup's answer is the login's.
  expect(
    readClaudeProfilePlanType('token-ac3', undefined, undefined, undefined, () => true, 'refresh-l')
  ).toBe('pro')
})
