import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import { RateLimitService } from './rate-limit-service'

const {
  claudeFetch,
  codexFetch,
  codexConsumeResetCredit,
  antigravityFetch,
  copilotFetch,
  resolveWslDefaultDistro
} = vi.hoisted(() => ({
  claudeFetch: vi.fn(),
  codexFetch: vi.fn(),
  codexConsumeResetCredit: vi.fn(),
  antigravityFetch: vi.fn(),
  copilotFetch: vi.fn(),
  resolveWslDefaultDistro: vi.fn()
}))

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: claudeFetch
}))
vi.mock('../providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: codexFetch,
  consumeCodexRateLimitResetCredit: codexConsumeResetCredit
}))
vi.mock('../providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: antigravityFetch
}))
vi.mock('../providers/copilot/copilot-wsl-usage', () => ({
  readCopilotUsageForTarget: copilotFetch
}))
vi.mock('../../wsl/discovery/wsl-default-distro', () => ({
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT: null
}))
vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

function ok(provider: 'claude' | 'codex' | 'antigravity', usedPercent: number): ProviderRateLimits {
  return {
    provider,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok'
  }
}

const preparation: ClaudeRuntimeAuthPreparation = {
  configDir: '/home/u/.claude',
  envPatch: {},
  provenance: 'wsl:Ubuntu'
}

const ubuntu = { runtime: 'wsl', wslDistro: 'Ubuntu' } as const
const both = ['claude', 'codex'] as const
const realPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

beforeEach(() => setPlatform('win32'))
afterEach(() => setPlatform(realPlatform))

it('reads a WSL distro usage without switching the desktop fetch target or publishing state', async () => {
  claudeFetch.mockResolvedValue(ok('claude', 42))
  codexFetch.mockResolvedValue(ok('codex', 24))
  const claudeTargets: unknown[] = []
  const codexTargets: unknown[] = []
  const service = new RateLimitService()
  service.setClaudeAuthPreparationResolver(async (target) => {
    claudeTargets.push(target)
    return preparation
  })
  service.setCodexHomePathResolver(async (target) => {
    codexTargets.push(target)
    return { kind: 'ready', codexHomePath: '/home/u/.codex' }
  })

  const read = await service.readUsageForRuntimeTarget(ubuntu, both, () => ({
    claude: 'a',
    codex: null
  }))
  expect(read.claude).toEqual({ accountId: 'a', reading: ok('claude', 42) })
  expect(read.codex).toEqual({ accountId: null, reading: ok('codex', 24) })
  expect(claudeTargets).toEqual([ubuntu])
  expect(codexTargets).toEqual([ubuntu])

  // The desktop's own fetch target and published state stay untouched by the read.
  const state = await service.getState()
  expect(state.claude).toBeNull()
  expect(state.codex).toBeNull()
  expect(state.claudeTarget).toEqual({ runtime: 'host', wslDistro: null })
  expect(state.codexTarget).toEqual({ runtime: 'host', wslDistro: null })
})

it('reads System default in WSL on an explicit request while automatic reads remain gated', async () => {
  claudeFetch.mockClear().mockResolvedValue(ok('claude', 42))
  codexFetch.mockClear().mockResolvedValue(ok('codex', 24))
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver(() => 'disabled')
  service.setClaudeAuthPreparationResolver(async () => preparation)
  service.setCodexHomePathResolver(async () => ({ kind: 'ready', codexHomePath: '/home/u/.codex' }))
  const selection = () => ({ claude: null, codex: null })

  expect(await service.readUsageForRuntimeTarget(ubuntu, both, selection)).toEqual({
    claude: { accountId: null, reading: null, automaticUsageOff: true },
    codex: { accountId: null, reading: null, automaticUsageOff: true }
  })
  expect(claudeFetch).not.toHaveBeenCalled()
  expect(codexFetch).not.toHaveBeenCalled()
  expect(await service.readUsageForRuntimeTarget(ubuntu, both, selection, true)).toEqual({
    claude: { accountId: null, reading: ok('claude', 42), automaticUsageOff: true },
    codex: { accountId: null, reading: ok('codex', 24), automaticUsageOff: true }
  })

  expect((await service.refreshClaudeForTarget(ubuntu, true)).claude?.session?.usedPercent).toBe(42)
  expect((await service.refreshCodexForTarget(ubuntu, true)).codex?.session?.usedPercent).toBe(24)
  await service.refreshClaudeForTarget(ubuntu)
  await service.refreshCodexForTarget(ubuntu)
  expect(claudeFetch).toHaveBeenCalledTimes(2)
  expect(codexFetch).toHaveBeenCalledTimes(2)

  service.setClaudeOAuthUsageEnabledResolver(() => false)
  expect(await service.readUsageForRuntimeTarget(ubuntu, ['claude'], selection)).toEqual({
    claude: { accountId: null, reading: null }
  })
})

it('tells a renewed login from a replaced one while automatic usage is off', async () => {
  claudeFetch.mockReset().mockResolvedValue(ok('claude', 42))
  codexFetch.mockReset().mockResolvedValue(ok('codex', 24))
  const home = mkdtempSync(join(tmpdir(), 'orca-target-login-'))
  const signIn = (user: string, renewal: number): void => {
    const idToken = Buffer.from(JSON.stringify({ email: user, exp: renewal })).toString('base64url')
    const tokens = { access_token: `a${renewal}`, id_token: `h.${idToken}.s`, account_id: 'team' }
    const files = {
      '.claude.json': { oauthAccount: { emailAddress: user, organizationUuid: 'org' } },
      '.claude/.credentials.json': { claudeAiOauth: { accessToken: `${user}-${renewal}` } },
      '.codex/auth.json': { last_refresh: renewal, tokens }
    }
    for (const [name, contents] of Object.entries(files)) {
      writeFileSync(join(home, name), JSON.stringify(contents))
    }
  }
  mkdirSync(join(home, '.claude'))
  mkdirSync(join(home, '.codex'))
  signIn('a@example.com', 1)
  let running = true
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver(() => 'disabled')
  service.setClaudeAuthPreparationResolver(async () => ({
    ...preparation,
    configDir: join(home, '.claude'),
    ...(running ? {} : { usageError: 'not running' })
  }))
  service.setCodexHomePathResolver(async () =>
    running ? { kind: 'ready', codexHomePath: join(home, '.codex') } : { kind: 'skip' }
  )
  const selection = () => ({ claude: null, codex: null })
  try {
    const manual = await service.readUsageForRuntimeTarget(ubuntu, both, selection, true)
    const held = { claude: manual.claude?.login, codex: manual.codex?.login }
    const changed = async () => {
      const read = await service.readUsageForRuntimeTarget(ubuntu, both, selection, false, held)
      return [read.claude?.heldLoginChanged === true, read.codex?.heldLoginChanged === true]
    }
    expect(await changed()).toEqual([false, false])
    signIn('a@example.com', 2)
    expect(await changed()).toEqual([false, false])
    // Same organization and workspace, but another person's quota.
    signIn('b@example.com', 3)
    expect(await changed()).toEqual([true, true])
    running = false
    expect(await changed()).toEqual([false, false])
    running = true
    rmSync(join(home, '.claude/.credentials.json'))
    rmSync(join(home, '.codex/auth.json'))
    expect(await changed()).toEqual([true, true])
    expect(claudeFetch).toHaveBeenCalledTimes(1)
    expect(codexFetch).toHaveBeenCalledTimes(1)

    // A login that was unreadable at Refresh is learned by the first check that can read it.
    const unknown = { claude: null, codex: null }
    const learn = () => service.readUsageForRuntimeTarget(ubuntu, both, selection, false, unknown)
    const skipped = { accountId: null, reading: null, automaticUsageOff: true }
    const signedOut = { ...skipped, heldLoginChanged: true }
    expect(await learn()).toEqual({ claude: signedOut, codex: signedOut })
    signIn('a@example.com', 4)
    expect(await learn()).toEqual({
      claude: { ...skipped, login: held.claude },
      codex: { ...skipped, login: held.codex }
    })
    writeFileSync(join(home, '.claude.json'), '{"oauthAcc')
    writeFileSync(join(home, '.codex/auth.json'), '{"tok')
    expect(await learn()).toEqual({ claude: skipped, codex: skipped })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it.each([
  { explicit: false, name: 'an automatic skip' },
  { explicit: true, name: 'an explicit reading' }
])('withdraws $name when Claude OAuth usage is turned off behind a slow Codex read', async (c) => {
  claudeFetch.mockReset().mockResolvedValue(ok('claude', 42))
  const codex = Promise.withResolvers<ProviderRateLimits>()
  codexFetch.mockReset().mockReturnValue(codex.promise)
  let oauthEnabled = true
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver((id) => (id === 'claude' ? 'disabled' : 'enabled'))
  service.setClaudeOAuthUsageEnabledResolver(() => oauthEnabled)
  service.setClaudeAuthPreparationResolver(async () => preparation)
  service.setCodexHomePathResolver(async () => ({ kind: 'ready', codexHomePath: '/home/u/.codex' }))
  const selection = () => ({ claude: null, codex: null })

  const pending = service.readUsageForRuntimeTarget(ubuntu, both, selection, c.explicit)
  await vi.waitFor(() => {
    expect(codexFetch).toHaveBeenCalledTimes(1)
    expect(claudeFetch).toHaveBeenCalledTimes(c.explicit ? 1 : 0)
  })
  oauthEnabled = false
  codex.resolve(ok('codex', 24))
  expect(await pending).toEqual({
    claude: { accountId: null, reading: null },
    codex: { accountId: null, reading: ok('codex', 24) }
  })
})

it('labels a reading taken across a switch with the account actually read, or drops it', async () => {
  claudeFetch.mockResolvedValue(ok('claude', 42))
  codexFetch.mockResolvedValue(ok('codex', 24))
  const service = new RateLimitService()
  // The resolvers re-read settings after the switch, so they read account B.
  service.setClaudeAuthPreparationResolver(async () => ({
    ...preparation,
    readingAccount: { accountId: 'b', ...ubuntu }
  }))
  service.setCodexHomePathResolver(async () => ({ kind: 'ready', codexHomePath: '/shared' }))
  const selections = [
    { claude: 'a', codex: 'a' },
    { claude: 'b', codex: 'b' }
  ]

  const read = await service.readUsageForRuntimeTarget(ubuntu, both, () => selections.shift()!)
  expect(read.claude?.accountId).toBe('b')
  // Codex names no reading account, so a reading across the switch belongs to nobody.
  expect(read.codex).toBeUndefined()

  // An explicit System default reading stays System default across a switch.
  service.setClaudeAuthPreparationResolver(async () => ({
    ...preparation,
    readingAccount: { accountId: null, ...ubuntu }
  }))
  const next = [
    { claude: null, codex: null },
    { claude: 'a', codex: null }
  ]
  const res = await service.readUsageForRuntimeTarget(ubuntu, ['claude'], () => next.shift()!)
  expect(res.claude?.accountId).toBeNull()
})

it('fails a WSL read closed off Windows but leaves a Windows distro-less target to the resolvers', async () => {
  claudeFetch.mockResolvedValue(ok('claude', 42))
  const claudeTargets: unknown[] = []
  const service = new RateLimitService()
  service.setClaudeAuthPreparationResolver(async (target) => {
    claudeTargets.push(target)
    return preparation
  })
  const selection = () => ({ claude: null, codex: null })
  const anyDistro = { runtime: 'wsl', wslDistro: null } as const

  const windows = await service.readUsageForRuntimeTarget(anyDistro, ['claude'], selection)
  expect(windows.claude?.reading?.session?.usedPercent).toBe(42)
  expect(claudeTargets).toEqual([anyDistro])

  setPlatform('darwin')
  const mac = await service.readUsageForRuntimeTarget(ubuntu, ['claude'], selection)
  expect(mac.claude?.reading?.status).toBe('error')
  expect(mac.claude?.reading?.session).toBeNull()
  expect(claudeTargets).toHaveLength(1)
})

it('reads only the providers it knows', async () => {
  const service = new RateLimitService()
  const probed: unknown[] = []
  service.setCodexHomePathResolver(async (target) => {
    probed.push(target)
    return { kind: 'skip' }
  })
  const untrusted: unknown = ['grok']
  const providers = Array.isArray(untrusted) ? untrusted : []
  await service.readUsageForRuntimeTarget(ubuntu, providers, () => ({ claude: null, codex: null }))
  expect(probed).toEqual([])
})

it('reads WSL Antigravity usage without switching desktop target, respects policy, and guards mid-read switches', async () => {
  antigravityFetch.mockReset().mockResolvedValue(ok('antigravity', 18))
  const service = new RateLimitService()
  const accounts = [
    {
      accountId: 'acc-1',
      email: 'wsl@example.com',
      active: true,
      selected: true,
      rateLimits: ok('antigravity', 18)
    }
  ]
  const finish = vi.fn().mockResolvedValue({
    switched: false,
    account: { id: 'acc-1', email: 'wsl@example.com' },
    accounts
  })
  service.setAntigravityAccountUsageRecorder({
    readSnapshot: vi.fn().mockResolvedValue({
      accounts,
      login: { accountId: 'acc-1', tokenFingerprint: 'fp-1' }
    }),
    finish,
    seedCachedUsage: vi.fn().mockResolvedValue([])
  })

  const read = await service.readAntigravityUsageForTarget(ubuntu)
  expect(read.reading?.session?.usedPercent).toBe(18)
  expect(read.reading?.usageMetadata?.account).toEqual({
    id: 'acc-1',
    email: 'wsl@example.com'
  })
  expect(read.accounts).toEqual(accounts)
  expect(antigravityFetch).toHaveBeenCalledWith(expect.objectContaining({ target: ubuntu }))
  // Desktop target and published state stay untouched.
  const state = await service.getState()
  expect(state.antigravity).toBeNull()
  expect(state.antigravityTarget).toEqual({ runtime: 'host', wslDistro: null })

  // Mid-fetch login switch or skipped verification drops the unverified reading and flags switched.
  finish.mockResolvedValueOnce({ switched: true, account: null, accounts: [] })
  expect(await service.readAntigravityUsageForTarget(ubuntu)).toEqual({
    reading: null,
    accounts: [],
    switched: true
  })
  finish.mockResolvedValueOnce(null)
  expect(await service.readAntigravityUsageForTarget(ubuntu)).toEqual({
    reading: null,
    accounts: [],
    switched: true
  })

  // Default WSL distro (wslDistro: null) resolving to Ubuntu shares the live lane and honors its sign-in hold.
  resolveWslDefaultDistro.mockResolvedValue('Ubuntu')
  const heldReading: ProviderRateLimits = {
    ...ok('antigravity', 0),
    session: null,
    status: 'unavailable',
    usageMetadata: { failureKind: 'missing-credentials', retryAtMs: Number.MAX_SAFE_INTEGER }
  }
  antigravityFetch.mockReset().mockResolvedValue(heldReading)
  service.setAntigravityFetchTarget({ runtime: 'wsl', wslDistro: null })
  await service.refreshAntigravity()
  expect(antigravityFetch).toHaveBeenCalledTimes(1)
  const shared = await service.readAntigravityUsageForTarget(ubuntu)
  expect(shared.reading?.usageMetadata?.retryAtMs).toBe(Number.MAX_SAFE_INTEGER)
  expect(antigravityFetch).toHaveBeenCalledTimes(1)

  // Disabled provider policy skips spawning agy completely.
  antigravityFetch.mockClear()
  service.setProviderUsagePolicyResolver(() => 'disabled')
  expect(await service.readAntigravityUsageForTarget(ubuntu)).toEqual({
    reading: null,
    accounts: []
  })
  expect(antigravityFetch).not.toHaveBeenCalled()

  // Off Windows, WSL Antigravity reads fail closed.
  setPlatform('darwin')
  const mac = await service.readAntigravityUsageForTarget(ubuntu)
  expect(mac.reading?.status).toBe('error')
  expect(mac.reading?.session).toBeNull()
  expect(antigravityFetch).not.toHaveBeenCalled()
})

it('coalesces concurrent WSL Antigravity reads per resolved distro and aborts superseded or stopped reads', async () => {
  resolveWslDefaultDistro.mockResolvedValue('Ubuntu')
  const signals: AbortSignal[] = []
  const firstRead = Promise.withResolvers<ProviderRateLimits>()
  const secondRead = Promise.withResolvers<ProviderRateLimits>()
  antigravityFetch
    .mockReset()
    .mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal)
      return firstRead.promise
    })
    .mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal)
      return secondRead.promise
    })

  const service = new RateLimitService()
  // Concurrent non-explicit reads across casing and default distro coalesce into one probe.
  const p1 = service.readAntigravityUsageForTarget(ubuntu, false)
  const p2 = service.readAntigravityUsageForTarget({ runtime: 'wsl', wslDistro: 'ubuntu' }, false)
  const p3 = service.readAntigravityUsageForTarget({ runtime: 'wsl', wslDistro: null }, false)
  await vi.waitFor(() => expect(antigravityFetch).toHaveBeenCalledTimes(1))

  // An explicit refresh immediately aborts the superseded probe's AbortSignal and runs fresh.
  const forced = service.readAntigravityUsageForTarget(ubuntu, true)
  await vi.waitFor(() => expect(antigravityFetch).toHaveBeenCalledTimes(2))
  expect(signals[0]?.aborted).toBe(true)
  expect(signals[1]?.aborted).toBe(false)

  secondRead.resolve(ok('antigravity', 37))
  const [r1, r2, r3, rForced] = await Promise.all([p1, p2, p3, forced])
  expect(rForced.reading?.session?.usedPercent).toBe(37)
  expect(r1.reading?.session?.usedPercent).toBe(37)
  expect(r2.reading?.session?.usedPercent).toBe(37)
  expect(r3.reading?.session?.usedPercent).toBe(37)

  // Map entry is cleaned up in .finally(): a subsequent read starts a new probe, aborted on stop().
  const thirdRead = Promise.withResolvers<ProviderRateLimits>()
  antigravityFetch.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
    signals.push(signal)
    return thirdRead.promise
  })
  const afterDone = service.readAntigravityUsageForTarget(ubuntu, false)
  await vi.waitFor(() => expect(antigravityFetch).toHaveBeenCalledTimes(3))
  expect(signals[2]?.aborted).toBe(false)

  service.stop()
  expect(signals[2]?.aborted).toBe(true)
  expect(await afterDone).toEqual({ reading: null, accounts: [] })
})

it('does not reuse a stale WSL default-distro snapshot for another distro and surfaces finish errors for backoff', async () => {
  const service = new RateLimitService()
  // Default WSL distro starts on Ubuntu; cache Ubuntu's reading on the live lane.
  resolveWslDefaultDistro.mockResolvedValue('Ubuntu')
  const ubuntuReading: ProviderRateLimits = {
    ...ok('antigravity', 11),
    usageMetadata: { authProvenance: 'wsl:ubuntu:account:u1' }
  }
  const debianReading: ProviderRateLimits = {
    ...ok('antigravity', 64),
    usageMetadata: { authProvenance: 'wsl:debian:account:d1' }
  }
  antigravityFetch
    .mockReset()
    .mockResolvedValueOnce(ubuntuReading)
    .mockResolvedValueOnce(debianReading)
  service.setAntigravityFetchTarget({ runtime: 'wsl', wslDistro: null })
  await service.refreshAntigravity()

  // Changing WSL's default to Debian must not serve cached Ubuntu quota for a named Debian request.
  resolveWslDefaultDistro.mockResolvedValue('Debian')
  const debian = { runtime: 'wsl', wslDistro: 'Debian' } as const
  const result = await service.readAntigravityUsageForTarget(debian)
  expect(result.reading?.session?.usedPercent).toBe(64)
  expect(antigravityFetch).toHaveBeenLastCalledWith(expect.objectContaining({ target: debian }))

  // A rejecting recorder.finish must return a transient error (never switched: true) and pass an AbortSignal.
  const finish = vi.fn().mockRejectedValueOnce(new Error('wsl read failed'))
  const readSnapshot = vi.fn().mockResolvedValue({
    accounts: [],
    login: { kind: 'credential', key: 'k1', accountId: 'd1', email: null, credential: {} }
  })
  service.setAntigravityAccountUsageRecorder({
    readSnapshot,
    finish,
    seedCachedUsage: vi.fn().mockResolvedValue([])
  })
  antigravityFetch.mockResolvedValueOnce(debianReading)
  const failedVerify = await service.readAntigravityUsageForTarget(debian, true)
  expect(failedVerify.switched).toBeUndefined()
  expect(failedVerify.reading?.status).toBe('error')
  expect(failedVerify.reading?.session).toBeNull()
  expect(readSnapshot).toHaveBeenCalledWith(debian, expect.any(AbortSignal))
  expect(finish).toHaveBeenCalledWith(
    debian,
    expect.anything(),
    debianReading,
    expect.any(AbortSignal)
  )
})

it('reads WSL Copilot as System default across selection moves, keeps errors attributed, and returns null on disable abort', async () => {
  const copilot: ProviderRateLimits = {
    provider: 'copilot',
    session: null,
    weekly: null,
    buckets: [],
    updatedAt: 1,
    error: null,
    status: 'ok'
  }
  copilotFetch.mockReset().mockResolvedValueOnce(copilot)
  let selected = 'a'
  const service = new RateLimitService()
  const okRead = await service.readUsageForRuntimeTarget(ubuntu, ['copilot'], () => {
    selected = selected === 'a' ? 'b' : 'a'
    return { claude: selected, codex: null }
  })
  expect(okRead).toEqual({ copilot: { accountId: null, reading: copilot } })

  copilotFetch.mockRejectedValueOnce(new Error('Could not read WSL (Ubuntu)'))
  const errRead = await service.readUsageForRuntimeTarget(ubuntu, ['copilot'], () => ({
    claude: null,
    codex: null
  }))
  expect(errRead.copilot?.accountId).toBeNull()
  expect(errRead.copilot?.reading?.status).toBe('error')

  let policy: 'enabled' | 'disabled' = 'enabled'
  service.setProviderUsagePolicyResolver(() => policy)
  copilotFetch.mockImplementationOnce(
    (_target: unknown, signal: AbortSignal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
  )
  const pending = service.readUsageForRuntimeTarget(ubuntu, ['copilot'], () => ({
    claude: null,
    codex: null
  }))
  await vi.waitFor(() => expect(copilotFetch).toHaveBeenCalledTimes(3))
  policy = 'disabled'
  service.reconcileProviderUsage()
  expect(await pending).toEqual({ copilot: { accountId: null, reading: null } })
})

it('settles unconfirmed before running host Antigravity target reads on missing login or snapshot failure', async () => {
  antigravityFetch.mockReset().mockResolvedValue(ok('antigravity', 91))
  const service = new RateLimitService()
  const hostTarget = { runtime: 'host', wslDistro: null } as const
  const saved = [
    {
      accountId: 'acc-1',
      email: 'saved@example.test',
      active: false,
      selected: true,
      rateLimits: null
    }
  ]
  service.setAntigravityAccountUsageRecorder({
    readSnapshot: vi.fn().mockResolvedValue({ accounts: saved, login: null }),
    finish: vi.fn().mockResolvedValue(null),
    seedCachedUsage: vi.fn().mockResolvedValue([])
  })
  const missingLogin = await service.readAntigravityUsageForTarget(hostTarget)
  expect(missingLogin.switched).toBeUndefined()
  expect(missingLogin.reading?.status).toBe('error')
  expect(missingLogin.reading?.session).toBeNull()
  expect(missingLogin.accounts).toEqual(saved)
  expect(antigravityFetch).not.toHaveBeenCalled()

  // Snapshot failure (even with a warm cache) must also settle unconfirmed without running usage.
  service.setAntigravityAccountUsageRecorder({
    readSnapshot: vi.fn().mockRejectedValue(new Error('vault unreadable')),
    finish: vi.fn().mockResolvedValue(null),
    seedCachedUsage: vi.fn().mockResolvedValue([])
  })
  const failedSnapshot = await service.readAntigravityUsageForTarget(hostTarget, true)
  expect(failedSnapshot.switched).toBeUndefined()
  expect(failedSnapshot.reading?.status).toBe('error')
  expect(failedSnapshot.reading?.session).toBeNull()
  expect(failedSnapshot.accounts).toEqual([])
  expect(antigravityFetch).not.toHaveBeenCalled()
})

it('guards shared-home Codex reset-credit switches from overwriting the newly selected account', async () => {
  const service = new RateLimitService()
  const hostTarget = { runtime: 'host', wslDistro: null } as const
  const redeem = Promise.withResolvers<'reset'>()
  codexConsumeResetCredit.mockReset().mockReturnValueOnce(redeem.promise)
  codexFetch.mockReset().mockResolvedValue(ok('codex', 0))
  service.setCodexHomePathResolver(async () => ({ kind: 'ready', codexHomePath: '/shared-codex' }))
  const pendingReset = service.consumeCodexRateLimitResetCredit({
    idempotencyKey: 'reset-key-1',
    target: hostTarget,
    codexHomePath: '/shared-codex'
  })
  await vi.waitFor(() => expect(codexConsumeResetCredit).toHaveBeenCalledTimes(1))
  await service.refreshForCodexAccountChange('acc-old', hostTarget, { skipFetch: true })
  redeem.resolve('reset')
  await pendingReset
  expect((await service.getState()).codex).toBeNull()
})
