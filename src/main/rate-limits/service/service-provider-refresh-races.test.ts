import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { MIN_REFETCH_MS } from './service-types'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type * as ZcodeUsageCredentials from '../providers/zcode/zcode-usage-credentials'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../shared/status-bar/status-bar-defaults'
import type { StatusBarItem } from '../../../shared/ui-chrome/ui-chrome-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { resolveProviderUsagePolicy } from '../../providers/accounts/provider-usage-policy'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { fetchCopilotRateLimits } from '../providers/copilot/copilot-fetcher'
import { fetchCursorRateLimits } from '../providers/cursor/cursor-fetcher'
import { readCursorAuthSession, type CursorAuthReadResult } from '../providers/cursor/cursor-auth'
import { fetchGrokRateLimits } from '../providers/grok/grok-fetcher'
import { readGrokAuthSession } from '../providers/grok/grok-auth'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import { fetchMiniMaxRateLimits } from '../providers/minimax/minimax-fetcher'
import { fetchMuseRateLimits } from '../providers/muse/muse-usage-fetcher'
import { fetchOpenCodeGoUsage } from '../providers/opencode-go/opencode-go-usage-source-selection'
import { fetchZcodeRateLimits } from '../providers/zcode/zcode-usage-fetcher'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
import { refreshDesktopUsage } from '../../ipc/rate-limits'
import { RateLimitService } from './rate-limit-service'
import { CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE } from '../providers/claude/claude-usage-result'

const { okReading } = vi.hoisted(() => ({
  okReading: (provider: ProviderRateLimits['provider'], usedPercent = 25): ProviderRateLimits => ({
    provider,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  })
}))

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: vi.fn()
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))
vi.mock('../providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: vi.fn()
}))
vi.mock('../providers/kimi/kimi-fetcher', () => ({
  fetchKimiRateLimits: vi.fn()
}))
vi.mock('../providers/minimax/minimax-fetcher', () => ({
  fetchMiniMaxRateLimits: vi.fn()
}))
vi.mock('../providers/grok/grok-fetcher', () => ({
  fetchGrokRateLimits: vi.fn()
}))
vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: vi.fn(() => ({ status: 'missing' as const }))
}))
vi.mock('../providers/cursor/cursor-fetcher', () => ({
  fetchCursorRateLimits: vi.fn()
}))
vi.mock('../providers/cursor/cursor-auth', () => ({
  readCursorAuthSession: vi.fn(async () => ({ status: 'missing' as const }))
}))
vi.mock('../providers/zcode/zcode-usage-fetcher', () => ({
  fetchZcodeRateLimits: vi.fn()
}))
vi.mock('../providers/zcode/zcode-usage-credentials', async (importOriginal) => ({
  ...(await importOriginal<typeof ZcodeUsageCredentials>()),
  isZcodeUsageCredentialCurrent: vi.fn(() => true)
}))
vi.mock('../providers/mistral-vibe/mistral-vibe-usage-fetcher', () => ({
  fetchMistralVibeRateLimits: async () => okReading('mistral-vibe', 99)
}))
vi.mock('../providers/fireworks-nexus/fireworks-nexus-fetcher', () => ({
  fetchFireworksNexusUsage: async () => okReading('fireworks-nexus', 99)
}))
vi.mock('../providers/muse/muse-usage-fetcher', () => ({
  fetchMuseRateLimits: vi.fn()
}))
vi.mock('../providers/copilot/copilot-fetcher', () => ({
  fetchCopilotRateLimits: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({
  hasMiniMaxApiKey: async () => false
}))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({
  hasZcodePlanApiKey: async () => false
}))

const START_MS = Date.parse('2026-11-30T12:00:00Z')

type PolicyHarnessState = {
  disabledTuiAgents: TuiAgent[]
  statusBarVisible?: boolean
  statusBarItems?: StatusBarItem[]
  claudeManagedAccounts?: { id: string }[]
  codexManagedAccounts?: { id: string }[]
}

function wirePolicy(service: RateLimitService, state: PolicyHarnessState) {
  service.setProviderUsagePolicyResolver((provider, context) =>
    resolveProviderUsagePolicy(
      provider,
      {
        disabledTuiAgents: state.disabledTuiAgents,
        claudeManagedAccounts: state.claudeManagedAccounts ?? [],
        codexManagedAccounts: state.codexManagedAccounts ?? []
      },
      {
        statusBarVisible: state.statusBarVisible ?? true,
        statusBarItems: state.statusBarItems ?? DEFAULT_STATUS_BAR_ITEMS
      },
      context
    )
  )
}

describe('RateLimitService provider refresh races', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START_MS)
    vi.mocked(fetchActiveClaudeRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('claude', 11))
    vi.mocked(fetchAntigravityRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('antigravity', 15))
    vi.mocked(fetchInactiveClaudeAccountUsage)
      .mockReset()
      .mockImplementation(async () => okReading('claude', 12))
    vi.mocked(fetchCodexRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('codex', 22))
    vi.mocked(fetchOpenCodeGoUsage)
      .mockReset()
      .mockImplementation(async () => okReading('opencode-go', 33))
    vi.mocked(fetchKimiRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('kimi', 44))
    vi.mocked(fetchMiniMaxRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('minimax', 55))
    vi.mocked(fetchGrokRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('grok', 66))
    vi.mocked(readGrokAuthSession).mockReset().mockReturnValue({ status: 'missing' })
    vi.mocked(fetchCursorRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('cursor', 77))
    vi.mocked(readCursorAuthSession).mockReset().mockResolvedValue({ status: 'missing' })
    vi.mocked(fetchZcodeRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('zcode', 88))
    vi.mocked(fetchMuseRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('muse', 99))
    vi.mocked(fetchCopilotRateLimits)
      .mockReset()
      .mockImplementation(async () => ({
        configured: false,
        rateLimits: okReading('copilot', 10)
      }))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('keeps hidden Cursor credentials untouched until an explicit refresh', async () => {
    const service = new RateLimitService()
    const settings: PolicyHarnessState = { disabledTuiAgents: ['cursor'], statusBarItems: [] }
    wirePolicy(service, settings)
    vi.mocked(readCursorAuthSession).mockRejectedValue(new Error('Unexpected credential access'))
    expect(await service.getCursorAccountStatus()).toBeNull()

    vi.mocked(readCursorAuthSession).mockResolvedValueOnce({ status: 'error', error: 'denied' })
    await service.refreshCursor()
    expect(await service.getCursorAccountStatus()).toMatchObject({
      signedIn: false,
      error: 'denied'
    })

    settings.statusBarItems = ['cursor']
    vi.mocked(readCursorAuthSession).mockResolvedValue({ status: 'missing' })
    await service.refresh()
    expect(await service.getCursorAccountStatus()).toMatchObject({ signedIn: false, error: null })
  })

  it('shares the new Cursor status across windows without reopening credentials for a stale reading', async () => {
    const service = new RateLimitService()
    wirePolicy(service, { disabledTuiAgents: [], statusBarItems: ['cursor'] })
    const session = {
      source: 'desktop' as const,
      token: { raw: 'test', subject: 'A', expiresAtMs: START_MS + 500 },
      email: null,
      displayName: null,
      membershipType: null,
      subscriptionStatus: null
    }
    vi.mocked(readCursorAuthSession)
      .mockRejectedValue(new Error('Unexpected credential access'))
      .mockResolvedValueOnce({ status: 'ok', session })
      .mockResolvedValueOnce({ status: 'ok', session })
    const first = await service.refreshCursor()
    expect(await service.getCursorAccountStatus()).toMatchObject({ tokenFresh: true })

    vi.setSystemTime(START_MS + 1000)
    vi.mocked(fetchCursorRateLimits).mockResolvedValueOnce({
      ...okReading('cursor'),
      status: 'error',
      error: 'expired',
      session: null,
      usageMetadata: { failureKind: 'stale-token' }
    })
    const next = await service.refreshCursor()
    expect(next.cursor?.updatedAt).toBe(first.cursor?.updatedAt)
    expect(next.cursor?.session?.usedPercent).toBe(77)
    expect(next.cursorStatusRevision).not.toBe(first.cursorStatusRevision)
    const other = await service.getStateForAccountStream()
    expect(other.rateLimits.cursorStatusRevision).toBe(next.cursorStatusRevision)
    const panels = await Promise.all([
      service.getCursorAccountStatus(),
      service.getCursorAccountStatus()
    ])
    expect(panels).toMatchObject([{ tokenFresh: false }, { tokenFresh: false }])
  })

  it.each(['B', 'signed out'])(
    'selects the current account after Cursor consent while switching to %s',
    async (target) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      const service = new RateLimitService()
      const consent = Promise.withResolvers<void>()
      const started = Promise.withResolvers<void>()
      let account = 'A'
      vi.mocked(readCursorAuthSession).mockImplementation(async (options) => {
        const selected = account
        if (options?.prompt) {
          started.resolve()
          await consent.promise
        }
        if (selected === 'signed out') {
          return { status: 'missing' }
        }
        return {
          status: 'ok',
          session: {
            source: 'desktop',
            token: { raw: selected, subject: selected, expiresAtMs: null },
            email: null,
            displayName: null,
            membershipType: null,
            subscriptionStatus: null
          }
        }
      })
      vi.mocked(fetchCursorRateLimits).mockImplementation(async ({ authReadResult } = {}) => {
        if (authReadResult?.status !== 'ok') {
          return { ...okReading('cursor'), status: 'unavailable', session: null }
        }
        return okReading('cursor', authReadResult.session.token.subject === 'B' ? 22 : 11)
      })
      const first = service.refreshCursor({ desktopPrompt: true })
      await started.promise
      const second = service.refreshCursor({ desktopPrompt: true })
      account = target
      expect((await service.refreshKimi()).kimi?.session?.usedPercent).toBe(44)
      expect(fetchCursorRateLimits).not.toHaveBeenCalled()
      consent.resolve()
      for (const state of await Promise.all([first, second])) {
        expect(state.cursor?.session?.usedPercent).toBe(target === 'B' ? 22 : undefined)
        expect(state.cursorAuthConfigured).toBe(target === 'B')
      }
      expect(fetchCursorRateLimits).toHaveBeenCalledOnce()
    }
  )

  it('drops a stopped preparation without clearing the restarted desktop refresh', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const service = new RateLimitService()
    const old = Promise.withResolvers<CursorAuthReadResult>()
    const fresh = Promise.withResolvers<CursorAuthReadResult>()
    vi.mocked(readCursorAuthSession)
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(fresh.promise)
    const click = () => service.refreshCursor({ desktopPrompt: true })
    const stopped = click()
    await vi.waitFor(() => expect(readCursorAuthSession).toHaveBeenCalledOnce())
    service.stop()
    service.start({ fetchImmediately: false })
    const restarted = click()
    await vi.waitFor(() => expect(readCursorAuthSession).toHaveBeenCalledTimes(2))
    old.resolve({ status: 'missing' })
    await stopped
    expect(fetchCursorRateLimits).not.toHaveBeenCalled()
    const joined = click()
    fresh.reject(new Error('preparation failed'))
    for (const state of await Promise.all([restarted, joined])) {
      expect(state.cursor?.session?.usedPercent).toBe(77)
    }
    expect(fetchCursorRateLimits).toHaveBeenCalledOnce()
    service.stop()
  })

  it('keeps forced full and RPC refreshes noninteractive after denial', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const service = new RateLimitService()
    service.setProviderUsagePolicyResolver((provider) =>
      provider === 'cursor' ? 'enabled' : 'disabled'
    )
    const denied = vi.fn()
    vi.mocked(readCursorAuthSession).mockImplementation(async (options) => {
      if (options?.prompt) {
        denied()
      }
      return { status: 'error', error: 'denied' }
    })
    vi.mocked(fetchCursorRateLimits).mockImplementation(async ({ authReadResult } = {}) => ({
      ...okReading('cursor'),
      status: 'error',
      error: authReadResult?.status === 'error' ? authReadResult.error : null
    }))
    await service.refreshCursor({ desktopPrompt: true })
    expect((await service.refresh()).cursor?.error).toBe('denied')
    expect((await service.refreshCursor()).cursor?.error).toBe('denied')
    expect(denied).toHaveBeenCalledOnce()
    expect(fetchCursorRateLimits).toHaveBeenCalledTimes(3)
  })

  it('clears live subscription windows once Claude switches to API-key billing', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    const service = new RateLimitService()
    wirePolicy(service, { disabledTuiAgents: [] })
    await service.refresh(['claude'])
    const resetsAt = START_MS / 1000 + 3600
    service.ingestLiveClaudeRateLimits({
      configDir: null,
      fiveHour: { used_percentage: 40, resets_at: resetsAt },
      sevenDay: { used_percentage: 10, resets_at: resetsAt }
    })
    expect((await service.getState()).claude?.usageMetadata?.source).toBe('live-session')
    vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce({
      provider: 'claude',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE,
      status: 'error',
      usageMetadata: {
        failureKind: 'usage-unavailable',
        authProvenance: 'system',
        attemptedSources: []
      }
    })
    expect((await service.refresh(['claude'])).claude).toMatchObject({
      status: 'error',
      session: null,
      weekly: null
    })
  })

  it('ignores live Claude usage while disabled and restores the earlier reading on re-enable', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    const service = new RateLimitService()
    const policy: PolicyHarnessState = { disabledTuiAgents: [] }
    wirePolicy(service, policy)
    await service.refresh(['claude'])
    const ingest = (usedPercent: number) =>
      service.ingestLiveClaudeRateLimits({
        configDir: null,
        fiveHour: { used_percentage: usedPercent, resets_at: START_MS / 1000 + 3600 },
        sevenDay: null
      })
    ingest(30)

    policy.disabledTuiAgents = ['claude', 'claude-agent-teams']
    service.reconcileProviderUsage()
    ingest(42)
    expect((await service.getState()).claude?.status).toBe('unavailable')

    policy.disabledTuiAgents = []
    service.reconcileProviderUsage()
    expect((await service.getState()).claude?.session?.usedPercent).toBe(30)
  })

  it('drains scoped System-default refreshes queued behind a global refresh', async () => {
    const service = new RateLimitService()
    wirePolicy(service, {
      disabledTuiAgents: ['claude', 'claude-agent-teams', 'codex'],
      statusBarVisible: false
    })
    const kimi = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchKimiRateLimits).mockReturnValueOnce(kimi.promise)
    const global = service.refresh()
    const scoped = service.refresh(['claude', 'codex'])
    kimi.resolve(okReading('kimi', 44))
    await global
    expect(await scoped).toMatchObject({
      claude: { session: { usedPercent: 11 } },
      codex: { session: { usedPercent: 22 } }
    })

    expect(await service.refresh()).toMatchObject({
      claude: { session: { usedPercent: 11 } },
      codex: { session: { usedPercent: 22 } }
    })
    expect(fetchActiveClaudeRateLimits).toHaveBeenCalledTimes(1)
    expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1)
  })

  it('keeps the latest explicit account readings through a later global refresh', async () => {
    const service = new RateLimitService()
    wirePolicy(service, {
      disabledTuiAgents: ['cursor', 'grok', 'opencode', 'opencode2', 'zcode'],
      statusBarVisible: false
    })
    await service.refreshCursor()
    await service.refreshGrok()
    await service.refreshOpenCodeGo()
    await service.refreshZcode()
    expect(await service.refresh()).toMatchObject({
      cursor: { session: { usedPercent: 77 } },
      grok: { session: { usedPercent: 66 } },
      opencodeGo: { session: { usedPercent: 33 } },
      zcode: { session: { usedPercent: 88 } }
    })
    expect(fetchCursorRateLimits).toHaveBeenCalledTimes(1)
    expect(fetchGrokRateLimits).toHaveBeenCalledTimes(1)
    expect(fetchOpenCodeGoUsage).toHaveBeenCalledTimes(1)
    expect(fetchZcodeRateLimits).toHaveBeenCalledTimes(1)
  })

  it('refreshes the selected Claude account now and the stale saved reading on submenu open', async () => {
    const service = new RateLimitService()
    service.setInactiveClaudeAccountsResolver(() => [{ id: 'saved' }])
    await service.fetchInactiveClaudeAccountsOnOpen()
    vi.setSystemTime(START_MS + 61_000)
    vi.mocked(fetchInactiveClaudeAccountUsage).mockResolvedValue(okReading('claude', 47))

    const readSaved = vi.spyOn(service, 'fetchInactiveClaudeAccountsOnOpen')
    let savedUsage: number | undefined
    const unsubscribe = service.onStateChange(({ rateLimits }) => {
      savedUsage =
        rateLimits.inactiveClaudeAccounts[0]?.rateLimits?.session?.usedPercent ?? undefined
    })
    const state = await refreshDesktopUsage(service, ['claude'])
    expect(state.claude?.session?.usedPercent).toBe(11)
    expect(readSaved).not.toHaveBeenCalled()
    await service.fetchInactiveClaudeAccountsOnOpen()
    await vi.waitFor(() => expect(savedUsage).toBe(47))
    unsubscribe()
  })

  it('refreshes the newly inactive Codex account while the previous selection is still resolving', async () => {
    const service = new RateLimitService()
    const home = Promise.withResolvers<{ kind: 'ready'; managedHomePath: string }>()
    let inactive = 'a'
    service.setInactiveCodexAccountsResolver(() => [
      {
        id: inactive,
        resolveHome: () =>
          inactive === 'a' ? home.promise : { kind: 'ready' as const, managedHomePath: 'b' }
      }
    ])

    const preview = service.fetchInactiveCodexAccountsOnOpen()
    inactive = 'b'
    await service.refreshForCodexAccountChange('b')
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce(okReading('codex', 63))
    const refresh = service.fetchInactiveCodexAccountsOnOpen(true)
    home.resolve({ kind: 'ready', managedHomePath: 'a' })
    await Promise.all([preview, refresh])

    expect((await service.getState()).inactiveCodexAccounts).toMatchObject([
      { accountId: 'b', rateLimits: { session: { usedPercent: 63 } } }
    ])
  })

  it('does not resolve saved Codex homes from the Usage header after the cooldown', async () => {
    const service = new RateLimitService()
    const resolveHome = vi.fn(() => ({ kind: 'ready' as const, managedHomePath: 'saved' }))
    service.setInactiveCodexAccountsResolver(() => [{ id: 'saved', resolveHome }])
    await service.fetchInactiveCodexAccountsOnOpen()
    vi.setSystemTime(START_MS + 61_000)
    resolveHome.mockClear()

    const state = await refreshDesktopUsage(service, ['codex'])
    expect(state.codex?.session?.usedPercent).toBe(22)
    expect(resolveHome).not.toHaveBeenCalled()

    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce(okReading('codex', 63))
    await service.fetchInactiveCodexAccountsOnOpen()
    expect(resolveHome).toHaveBeenCalledTimes(1)
    expect(
      (await service.getState()).inactiveCodexAccounts[0]?.rateLimits?.session?.usedPercent
    ).toBe(63)
  })

  it('refreshes saved Antigravity readings after a successful read clears its status', async () => {
    const service = new RateLimitService()
    vi.spyOn(service, 'refresh').mockResolvedValue({
      ...(await service.getState()),
      antigravityAccounts: [
        { accountId: 'saved', active: false, email: null, rateLimits: okReading('antigravity') }
      ],
      inactiveAntigravityReads: []
    })
    const read = vi.spyOn(service, 'fetchInactiveAntigravityAccountsOnOpen').mockResolvedValue()

    await refreshDesktopUsage(service, [])
    expect(read).toHaveBeenCalledExactlyOnceWith()
  })

  it('does not probe hidden native-chat previews with the Claude TUI and paired stream enabled', async () => {
    const service = new RateLimitService()
    wirePolicy(service, { disabledTuiAgents: [], statusBarVisible: false })
    const release = service.addUsageViewer()
    service.setInactiveClaudeAccountsResolver(() => [{ id: 'saved' }])
    await service.fetchInactiveClaudeAccountsOnOpen(true)
    expect((await service.getState()).inactiveClaudeAccounts).toEqual([])
    expect(fetchInactiveClaudeAccountUsage).not.toHaveBeenCalled()

    await service.fetchInactiveClaudeAccountsOnOpen()
    expect((await service.getState()).inactiveClaudeAccounts).toMatchObject([
      { accountId: 'saved', rateLimits: { session: { usedPercent: 12 } } }
    ])
    release()
  })

  it('settles queued refreshes if the current cycle loses its resolver', async () => {
    const service = new RateLimitService()
    const auth = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
    service.setClaudeAuthPreparationResolver(vi.fn().mockReturnValueOnce(auth.promise))
    const failure = new Error('Credential source closed')
    const global = service.refresh().catch((error: unknown) => error)
    let queuedError: unknown
    void service.refreshCursor().catch((error: unknown) => {
      queuedError = error
    })
    auth.reject(failure)
    expect(await global).toBe(failure)
    await Promise.resolve()
    expect(queuedError).toBe(failure)
    expect((await service.refreshCursor()).cursor?.session?.usedPercent).toBe(77)
    expect(fetchCursorRateLimits).toHaveBeenCalledTimes(1)
  })

  it('stops preparation after a cycle is cancelled during Codex home resolution', async () => {
    const service = new RateLimitService()
    const entered = Promise.withResolvers<void>()
    const home = Promise.withResolvers<{ kind: 'skip' }>()
    service.setCodexHomePathResolver(() => {
      entered.resolve()
      return home.promise
    })
    const openCodeCredentials = vi.fn(async () => '')
    service.setOpenCodeGoConfigResolver(
      () => ({ sessionCookie: '', workspaceIdOverride: '' }),
      openCodeCredentials
    )
    const pending = service.refresh()
    await entered.promise
    service.stop()
    home.resolve({ kind: 'skip' })
    await pending
    expect(openCodeCredentials).not.toHaveBeenCalled()
  })

  it('settles a refresh queued after stop() while the aborted cycle unwinds', async () => {
    const service = new RateLimitService()
    const entered = Promise.withResolvers<void>()
    const home = Promise.withResolvers<{ kind: 'skip' }>()
    service.setCodexHomePathResolver(() => {
      entered.resolve()
      return home.promise
    })
    const pending = service.refresh()
    await entered.promise
    service.stop()
    let queuedSettled = false
    void service.refreshCursor().then(() => {
      queuedSettled = true
    })
    home.resolve({ kind: 'skip' })
    await pending
    await vi.waitFor(() => expect(queuedSettled).toBe(true))
    expect(fetchCursorRateLimits).not.toHaveBeenCalled()
  })

  it('skips late credential revalidation for providers hidden while a sibling is pending', async () => {
    const service = new RateLimitService()
    const settings: PolicyHarnessState = { disabledTuiAgents: [] }
    wirePolicy(service, settings)
    const claude = vi.fn(async () => ({ envPatch: {}, provenance: 'system', configDir: '/claude' }))
    const codex = vi.fn(async () => ({ kind: 'ready' as const, codexHomePath: '/codex' }))
    const kimiStarted = Promise.withResolvers<void>()
    const kimi = Promise.withResolvers<ProviderRateLimits>()
    service.setClaudeAuthPreparationResolver(claude)
    service.setCodexHomePathResolver(codex)
    vi.mocked(fetchKimiRateLimits).mockImplementationOnce(() => {
      kimiStarted.resolve()
      return kimi.promise
    })
    const pending = service.refresh()
    await kimiStarted.promise
    settings.disabledTuiAgents = ['claude', 'claude-agent-teams', 'codex']
    service.reconcileProviderUsage()
    kimi.resolve(okReading('kimi', 44))
    expect((await pending).kimi?.session?.usedPercent).toBe(44)
    expect(claude).toHaveBeenCalledTimes(1)
    expect(codex).toHaveBeenCalledTimes(1)
  })

  it('settles configured-only credential probes against the policy that is current at completion', async () => {
    const service = new RateLimitService()
    const settings: PolicyHarnessState = { disabledTuiAgents: ['opencode', 'opencode2', 'zcode'] }
    wirePolicy(service, settings)
    const entered = Promise.withResolvers<void>()
    const key = Promise.withResolvers<string>()
    service.setOpenCodeGoConfigResolver(
      () => ({ sessionCookie: '', workspaceIdOverride: '' }),
      () => {
        entered.resolve()
        return key.promise
      }
    )
    service.setZcodePlanConfigResolver(async () => ({ site: 'zai', apiKey: '' }))
    const pending = service.refresh()
    await entered.promise
    settings.disabledTuiAgents = []
    service.reconcileProviderUsage()
    key.resolve('')
    expect((await pending).opencodeGo?.session?.usedPercent).toBe(33)
  })

  it('preserves settled readings when a pending cycle loses its provider signals', async () => {
    const service = new RateLimitService()
    const settings: PolicyHarnessState = { disabledTuiAgents: ['cursor'] }
    wirePolicy(service, settings)
    service.setOpenCodeGoConfigResolver(
      () => ({ sessionCookie: 'session=demo', workspaceIdOverride: '' }),
      async () => ''
    )
    service.setZcodePlanConfigResolver(async () => ({ site: 'zai', apiKey: 'plan-key' }))
    await service.refresh()
    const entered = Promise.withResolvers<void>()
    const auth = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
    service.setClaudeAuthPreparationResolver(() => {
      entered.resolve()
      return auth.promise
    })
    const pending = service.refresh()
    await entered.promise
    settings.statusBarVisible = false
    service.reconcileProviderUsage()
    settings.statusBarVisible = true
    settings.disabledTuiAgents = ['cursor', 'opencode', 'opencode2', 'zcode']
    service.reconcileProviderUsage()
    auth.resolve({ envPatch: {}, provenance: 'system', configDir: '/claude' })
    expect(await pending).toMatchObject({
      cursor: { session: { usedPercent: 77 } },
      opencodeGo: { session: { usedPercent: 33 } },
      zcode: { session: { usedPercent: 88 } }
    })
  })

  it('settles a loading OpenCode Go slot when its policy becomes configured-only', async () => {
    const service = new RateLimitService()
    const policy: PolicyHarnessState = { disabledTuiAgents: [] }
    wirePolicy(service, policy)
    const started = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchOpenCodeGoUsage).mockImplementationOnce(() => {
      started.resolve()
      return reading.promise
    })
    const pending = service.refresh()
    await started.promise
    expect((await service.getState()).opencodeGo?.status).toBe('fetching')
    policy.disabledTuiAgents = ['opencode', 'opencode2']
    service.reconcileProviderUsage()
    reading.resolve(okReading('opencode-go'))
    expect((await pending).opencodeGo?.status).toBe('unavailable')
  })

  it('invalidates a credential probe when its unavailable slot is hidden and re-enabled', async () => {
    const service = new RateLimitService()
    const policy: PolicyHarnessState = { disabledTuiAgents: ['opencode', 'opencode2'] }
    wirePolicy(service, policy)
    const entered = Promise.withResolvers<void>()
    const key = Promise.withResolvers<string>()
    service.setOpenCodeGoConfigResolver(
      () => ({ sessionCookie: '', workspaceIdOverride: '' }),
      vi
        .fn()
        .mockResolvedValueOnce('')
        .mockImplementationOnce(() => {
          entered.resolve()
          return key.promise
        })
    )
    expect((await service.refresh()).opencodeGo?.status).toBe('unavailable')
    const pending = service.refresh()
    await entered.promise
    policy.statusBarVisible = false
    service.reconcileProviderUsage()
    policy.statusBarVisible = true
    service.reconcileProviderUsage()
    key.resolve('discarded-key')
    await pending
    expect(fetchOpenCodeGoUsage).not.toHaveBeenCalled()
  })

  it('does not revalidate a settled Zcode result after the provider is hidden', async () => {
    const service = new RateLimitService()
    const policy: PolicyHarnessState = { disabledTuiAgents: [] }
    wirePolicy(service, policy)
    const zcodeRead = Promise.withResolvers<void>()
    const cursor = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchCursorRateLimits).mockReturnValueOnce(cursor.promise)
    vi.mocked(fetchZcodeRateLimits).mockImplementationOnce(async () => {
      zcodeRead.resolve()
      return okReading('zcode')
    })
    vi.mocked(isZcodeUsageCredentialCurrent).mockClear()
    const pending = service.refresh()
    await zcodeRead.promise
    policy.disabledTuiAgents = ['zcode']
    policy.statusBarVisible = false
    service.reconcileProviderUsage()
    cursor.resolve(okReading('cursor'))
    await pending
    expect(isZcodeUsageCredentialCurrent).not.toHaveBeenCalled()
  })

  it('counts a skipped Codex home from its decision even while Muse is settling', async () => {
    const service = new RateLimitService()
    service.setProviderUsagePolicyResolver((provider) =>
      provider === 'codex' || provider === 'muse' || provider === 'kimi' ? 'enabled' : 'disabled'
    )
    const codexHome = vi.fn(async () => ({ kind: 'skip' as const }))
    service.setCodexHomePathResolver(codexHome)
    const kimiStarted = Promise.withResolvers<void>()
    const kimi = Promise.withResolvers<ProviderRateLimits>()
    const muse = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchKimiRateLimits).mockImplementationOnce(() => {
      kimiStarted.resolve()
      return kimi.promise
    })
    vi.mocked(fetchMuseRateLimits).mockReturnValueOnce(muse.promise)
    const pending = service.refresh()
    await kimiStarted.promise
    vi.setSystemTime(START_MS + MIN_REFETCH_MS)
    kimi.resolve(okReading('kimi'))
    muse.resolve(okReading('muse'))
    await pending
    await service.refreshIfStale()
    expect(codexHome).toHaveBeenCalledTimes(2)
  })

  it('cancels the abandoned Muse attempt before restarting preparation', async () => {
    const service = new RateLimitService()
    wirePolicy(service, { disabledTuiAgents: [], statusBarItems: ['muse'] })
    const auth = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
    const muse = Promise.withResolvers<ProviderRateLimits>()
    const firstSignal = Promise.withResolvers<AbortSignal | undefined>()
    service.setClaudeAuthPreparationResolver(vi.fn().mockReturnValueOnce(auth.promise))
    vi.mocked(fetchMuseRateLimits)
      .mockImplementationOnce((options) => {
        const signal = options?.signal
        firstSignal.resolve(signal)
        signal?.addEventListener('abort', () => muse.resolve(okReading('muse')), { once: true })
        return muse.promise
      })
      .mockImplementationOnce(async () => {
        muse.resolve(okReading('muse'))
        return okReading('muse', 60)
      })
    const pending = service.refresh()
    const signal = await firstSignal.promise
    service.invalidateZcodeCredentialState()
    auth.resolve({ envPatch: {}, provenance: 'system', configDir: '/claude' })
    expect((await pending).muse?.session?.usedPercent).toBe(60)
    expect(signal?.aborted).toBe(true)
  })

  it('drops the previous Codex bars once the login has no usage to read', async () => {
    const service = new RateLimitService()
    wirePolicy(service, { disabledTuiAgents: [], statusBarItems: ['codex'] })
    expect((await service.refresh(['codex'])).codex?.session?.usedPercent).toBe(22)

    vi.setSystemTime(START_MS + MIN_REFETCH_MS)
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce({
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: 'chatgpt authentication required to read rate limits',
      status: 'error',
      usageMetadata: { failureKind: 'usage-unavailable' }
    })
    expect((await service.refresh(['codex'])).codex).toMatchObject({
      status: 'error',
      session: null,
      usageMetadata: { failureKind: 'usage-unavailable' }
    })
  })
})
