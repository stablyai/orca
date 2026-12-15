import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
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
import { readCursorAuthSession } from '../providers/cursor/cursor-auth'
import { fetchGrokRateLimits } from '../providers/grok/grok-fetcher'
import { readGrokAuthSession } from '../providers/grok/grok-auth'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import { fetchMiniMaxRateLimits } from '../providers/minimax/minimax-fetcher'
import { fetchMistralVibeRateLimits } from '../providers/mistral-vibe/mistral-vibe-usage-fetcher'
import { fetchMuseRateLimits } from '../providers/muse/muse-usage-fetcher'
import { fetchOpenCodeGoUsage } from '../providers/opencode-go/opencode-go-usage-source-selection'
import { fetchZcodeRateLimits } from '../providers/zcode/zcode-usage-fetcher'
import { RateLimitService } from './rate-limit-service'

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
vi.mock('../providers/mistral-vibe/mistral-vibe-usage-fetcher', () => ({
  fetchMistralVibeRateLimits: vi.fn()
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

function createMockWindow(focused = true) {
  let isFocused = focused
  const emitter = new EventEmitter()
  const win = Object.assign(emitter, {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => isFocused,
    webContents: { send: vi.fn() },
    setFocused: (next: boolean) => {
      isFocused = next
    }
  })
  return win
}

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

describe('RateLimitService disabled and hidden provider usage gating', () => {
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
    vi.mocked(fetchMistralVibeRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('mistral-vibe', 99))
    vi.mocked(fetchMuseRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('muse', 99))
    vi.mocked(fetchCopilotRateLimits)
      .mockReset()
      .mockImplementation(async () => ({
        configured: true,
        rateLimits: okReading('copilot', 10)
      }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('skips fetches and credential probes for all 8 disabled or hidden providers across refresh, focus, and targeted reads', async () => {
    const service = new RateLimitService()
    const claudeAuth = vi.fn(async () => ({
      envPatch: {},
      provenance: 'system',
      configDir: '/claude'
    }))
    const codexHome = vi.fn(async () => ({ kind: 'ready' as const, codexHomePath: '/codex' }))
    const openCodeConfig = vi.fn(() => ({ sessionCookie: '', workspaceIdOverride: '' }))
    const miniMaxConfig = vi.fn(async () => ({
      sessionCookie: '',
      groupId: '',
      models: 'general',
      endpoint: 'overseas' as const,
      apiKey: ''
    }))
    const zcodeConfig = vi.fn(async () => ({ site: 'zai' as const, apiKey: '' }))
    const kimiHome = vi.fn(async () => ({
      runtime: 'host' as const,
      wslDistro: null,
      path: '/kimi'
    }))

    service.setClaudeAuthPreparationResolver(claudeAuth)
    service.setCodexHomePathResolver(codexHome)
    service.setKimiHomeResolver(kimiHome)
    service.setOpenCodeGoConfigResolver(openCodeConfig, async () => '')
    service.setMiniMaxConfigResolver(miniMaxConfig)
    service.setZcodePlanConfigResolver(zcodeConfig)
    service.setInactiveClaudeAccountsResolver(() => [{ id: 'claude-2' }])
    service.setInactiveCodexAccountsResolver(() => [
      { id: 'codex-2', resolveHome: () => ({ kind: 'ready', managedHomePath: '/codex-2' }) }
    ])

    wirePolicy(service, {
      disabledTuiAgents: [
        'claude',
        'claude-agent-teams',
        'codex',
        'grok',
        'kimi',
        'cursor',
        'opencode',
        'opencode2',
        'zcode',
        'muse',
        'copilot'
      ],
      statusBarVisible: false
    })
    // Ignore the constructor's initial Grok auth check before the usage policy is attached.
    vi.mocked(readGrokAuthSession).mockClear()

    const win = createMockWindow(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the BrowserWindow surface attach() uses.
    service.attach(win as unknown as BrowserWindow)

    try {
      // Background refreshIfStale and window focus skip all 8 disabled/hidden providers and their probes.
      const state: RateLimitState = await service.refreshIfStale()
      expect(state.claude?.status).toBe('unavailable')
      expect(state.codex?.status).toBe('unavailable')
      expect(state.grok?.status).toBe('unavailable')
      expect(state.cursor?.status).toBe('unavailable')
      expect(state.opencodeGo?.status).toBe('unavailable')
      expect(state.zcode?.status).toBe('unavailable')
      expect(state.muse?.status).toBe('unavailable')
      expect(state.copilot?.status).toBe('unavailable')
      expect(state.minimax?.status).toBe('unavailable')
      expect(state.kimi?.status).toBe('unavailable')

      expect(claudeAuth).not.toHaveBeenCalled()
      expect(codexHome).not.toHaveBeenCalled()
      expect(kimiHome).not.toHaveBeenCalled()
      expect(openCodeConfig).not.toHaveBeenCalled()
      expect(miniMaxConfig).not.toHaveBeenCalled()
      expect(zcodeConfig).not.toHaveBeenCalled()
      expect(readGrokAuthSession).not.toHaveBeenCalled()
      expect(readCursorAuthSession).not.toHaveBeenCalled()
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
      expect(fetchCodexRateLimits).not.toHaveBeenCalled()
      expect(fetchOpenCodeGoUsage).not.toHaveBeenCalled()
      expect(fetchKimiRateLimits).not.toHaveBeenCalled()
      expect(fetchMiniMaxRateLimits).not.toHaveBeenCalled()
      expect(fetchGrokRateLimits).not.toHaveBeenCalled()
      expect(fetchCursorRateLimits).not.toHaveBeenCalled()
      expect(fetchZcodeRateLimits).not.toHaveBeenCalled()
      expect(fetchMistralVibeRateLimits).not.toHaveBeenCalled()
      expect(fetchMuseRateLimits).not.toHaveBeenCalled()
      expect(fetchCopilotRateLimits).not.toHaveBeenCalled()

      // Explicit refresh with no saved credentials still sends zero network requests for disabled providers.
      await service.refresh()
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
      expect(fetchCodexRateLimits).not.toHaveBeenCalled()
      expect(fetchOpenCodeGoUsage).not.toHaveBeenCalled()
      expect(fetchKimiRateLimits).not.toHaveBeenCalled()
      expect(fetchMiniMaxRateLimits).not.toHaveBeenCalled()
      expect(fetchGrokRateLimits).not.toHaveBeenCalled()
      expect(fetchCursorRateLimits).not.toHaveBeenCalled()
      expect(fetchZcodeRateLimits).not.toHaveBeenCalled()
      expect(fetchMistralVibeRateLimits).not.toHaveBeenCalled()
      expect(fetchMuseRateLimits).not.toHaveBeenCalled()
      expect(fetchCopilotRateLimits).not.toHaveBeenCalled()

      // Secondary preview/target paths skip disabled Claude/Codex without probing credentials.
      await service.fetchInactiveClaudeAccountsOnOpen()
      await service.fetchInactiveCodexAccountsOnOpen()
      expect(fetchInactiveClaudeAccountUsage).not.toHaveBeenCalled()
      expect(
        await service.readUsageForRuntimeTarget(
          { runtime: 'host', wslDistro: null },
          ['claude', 'codex'],
          () => ({
            claude: null,
            codex: null
          })
        )
      ).toEqual({
        claude: { accountId: null, reading: null },
        codex: { accountId: null, reading: null }
      })

      // Active native-chat quota recovery keeps working even when the TUI agent is disabled.
      expect(service.requestUsageReading('claude')).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchActiveClaudeRateLimits).toHaveBeenCalledTimes(1)

      // Window focus while all providers are disabled must not re-run a cycle.
      vi.mocked(fetchKimiRateLimits).mockClear()
      win.emit('focus')
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchKimiRateLimits).not.toHaveBeenCalled()
    } finally {
      service.stop()
    }
  })

  it('preserves separately configured ZCode and OpenCode Go usage while visible and skips unconfigured CLI fallback', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: ['opencode', 'opencode2', 'zcode'],
      statusBarVisible: true,
      statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS]
    }
    let opencodeCookie = ''
    let zcodeApiKey = ''
    const openCodeConfig = vi.fn(() => ({
      sessionCookie: opencodeCookie,
      workspaceIdOverride: ''
    }))
    const zcodeConfig = vi.fn(async () => ({ site: 'zai' as const, apiKey: zcodeApiKey }))

    service.setOpenCodeGoConfigResolver(openCodeConfig, async () => '')
    service.setZcodePlanConfigResolver(zcodeConfig)
    wirePolicy(service, policyState)

    try {
      // Without saved credentials, disabled agents skip CLI fallback and do not re-probe on repeated focus.
      const unconfigured = await service.refresh()
      expect(unconfigured.opencodeGo?.status).toBe('unavailable')
      expect(unconfigured.zcode?.status).toBe('unavailable')
      expect(fetchOpenCodeGoUsage).not.toHaveBeenCalled()
      expect(fetchZcodeRateLimits).not.toHaveBeenCalled()

      openCodeConfig.mockClear()
      zcodeConfig.mockClear()
      await service.refreshIfStale()
      expect(openCodeConfig).not.toHaveBeenCalled()
      expect(zcodeConfig).not.toHaveBeenCalled()

      // Saving separately configured credentials resumes usage while the status bar shows them.
      opencodeCookie = 'session=abc'
      zcodeApiKey = 'plan-key-123'
      service.invalidateOpenCodeGoCredentialState()
      service.invalidateZcodeCredentialState()
      const configured = await service.refresh()
      expect(configured.opencodeGo?.session?.usedPercent).toBe(33)
      expect(configured.zcode?.session?.usedPercent).toBe(88)
      expect(fetchOpenCodeGoUsage).toHaveBeenCalledTimes(1)
      expect(fetchZcodeRateLimits).toHaveBeenCalledTimes(1)

      // Hiding the status bar with no paired viewer stops both background and global refresh.
      policyState.statusBarVisible = false
      service.reconcileProviderUsage()
      vi.mocked(fetchOpenCodeGoUsage).mockClear()
      vi.mocked(fetchZcodeRateLimits).mockClear()
      const hidden = await service.refresh()
      expect(hidden.opencodeGo?.status).toBe('unavailable')
      expect(hidden.zcode?.status).toBe('unavailable')
      expect(fetchOpenCodeGoUsage).not.toHaveBeenCalled()
      expect(fetchZcodeRateLimits).not.toHaveBeenCalled()

      // Dedicated single-provider refreshes from Settings > Accounts still refresh when hidden.
      const forcedOpenCode = await service.refreshOpenCodeGo()
      expect(forcedOpenCode.opencodeGo?.session?.usedPercent).toBe(33)
      expect(fetchOpenCodeGoUsage).toHaveBeenCalledTimes(1)
      const forcedZcode = await service.refreshZcode()
      expect(forcedZcode.zcode?.session?.usedPercent).toBe(88)
      expect(fetchZcodeRateLimits).toHaveBeenCalledTimes(1)
    } finally {
      service.stop()
    }
  })

  it('preserves MiniMax and managed Claude/Codex accounts for paired viewers and stops on disconnect', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: ['claude', 'claude-agent-teams', 'codex'],
      statusBarVisible: false,
      claudeManagedAccounts: [{ id: 'claude-1' }],
      codexManagedAccounts: [{ id: 'codex-1' }]
    }
    wirePolicy(service, policyState)

    try {
      // No desktop status bar and no paired viewer: none of the three fetch.
      const unwatched = await service.refresh()
      expect(unwatched.claude?.status).toBe('unavailable')
      expect(unwatched.codex?.status).toBe('unavailable')
      expect(unwatched.minimax?.status).toBe('unavailable')
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
      expect(fetchCodexRateLimits).not.toHaveBeenCalled()
      expect(fetchMiniMaxRateLimits).not.toHaveBeenCalled()

      // A paired viewer shows separately configured accounts and MiniMax.
      const releaseViewer = service.addUsageViewer()
      try {
        const watched = await service.refreshIfStale()
        expect(watched.claude?.session?.usedPercent).toBe(11)
        expect(watched.codex?.session?.usedPercent).toBe(22)
        expect(watched.minimax?.session?.usedPercent).toBe(55)
      } finally {
        releaseViewer()
      }

      // Quick paired reconnect within MIN_REFETCH_MS restores fresh readings with zero fetches.
      vi.mocked(fetchActiveClaudeRateLimits).mockClear()
      vi.mocked(fetchCodexRateLimits).mockClear()
      vi.mocked(fetchMiniMaxRateLimits).mockClear()
      vi.mocked(fetchKimiRateLimits).mockClear()
      const releaseReconnect = service.addUsageViewer()
      try {
        const reconnected = await service.refreshIfStale()
        expect(reconnected.claude?.session?.usedPercent).toBe(11)
        expect(reconnected.codex?.session?.usedPercent).toBe(22)
        expect(reconnected.minimax?.session?.usedPercent).toBe(55)
        expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
        expect(fetchCodexRateLimits).not.toHaveBeenCalled()
        expect(fetchMiniMaxRateLimits).not.toHaveBeenCalled()
        expect(fetchKimiRateLimits).not.toHaveBeenCalled()
      } finally {
        releaseReconnect()
      }

      // Disconnecting the paired viewer settles them back to unavailable and stops further fetches.
      const afterDisconnect = await service.refresh()
      expect(afterDisconnect.claude?.status).toBe('unavailable')
      expect(afterDisconnect.codex?.status).toBe('unavailable')
      expect(afterDisconnect.minimax?.status).toBe('unavailable')
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
      expect(fetchCodexRateLimits).not.toHaveBeenCalled()
      expect(fetchMiniMaxRateLimits).not.toHaveBeenCalled()
    } finally {
      service.stop()
    }
  })

  it('keeps explicit refreshGrok working when Grok is disabled and aborts mid-flight requests on disable without cancelling siblings', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: ['grok'],
      statusBarVisible: true,
      statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS]
    }
    wirePolicy(service, policyState)

    try {
      // Explicit Grok refresh from Settings > Accounts still works.
      const explicit = await service.refreshGrok()
      expect(explicit.grok?.session?.usedPercent).toBe(66)
      expect(fetchGrokRateLimits).toHaveBeenCalledTimes(1)

      // Mid-flight MiniMax hide aborts only MiniMax, drops its late result, and lets Codex finish.
      const started = Promise.withResolvers<AbortSignal | undefined>()
      const lateMiniMax = Promise.withResolvers<ProviderRateLimits>()
      vi.mocked(fetchMiniMaxRateLimits).mockImplementationOnce((options) => {
        started.resolve(options.signal)
        return lateMiniMax.promise
      })
      const pending = service.refresh()
      const miniMaxSignal = await started.promise
      policyState.statusBarItems = DEFAULT_STATUS_BAR_ITEMS.filter((item) => item !== 'minimax')
      service.reconcileProviderUsage()
      expect(miniMaxSignal?.aborted).toBe(true)

      lateMiniMax.resolve(okReading('minimax', 91))
      const settled = await pending
      expect(settled.minimax?.status).toBe('unavailable')
      expect(settled.codex?.session?.usedPercent).toBe(22)
    } finally {
      service.stop()
    }
  })

  it('aborts inactive Codex probes on disable and skips fetchers disabled during preparation', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: [],
      statusBarVisible: true,
      statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS]
    }
    const authGate = Promise.withResolvers<{
      envPatch: Record<string, string>
      provenance: string
      configDir: string
    }>()
    service.setClaudeAuthPreparationResolver(() => authGate.promise)
    wirePolicy(service, policyState)

    try {
      // Disable Claude while auth preparation is still awaiting: fetcher must never start.
      const pendingRefresh = service.refresh()
      await vi.advanceTimersByTimeAsync(0)
      policyState.disabledTuiAgents = ['claude', 'claude-agent-teams']
      service.reconcileProviderUsage()
      authGate.resolve({ envPatch: {}, provenance: 'system', configDir: '/claude' })
      const refreshed = await pendingRefresh
      expect(refreshed.claude?.status).toBe('unavailable')
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()

      // Disabling Codex mid-flight during inactive account preview aborts its signal.
      const inactiveStarted = Promise.withResolvers<AbortSignal | undefined>()
      const inactiveHold = Promise.withResolvers<ProviderRateLimits>()
      vi.mocked(fetchCodexRateLimits).mockImplementationOnce((options) => {
        inactiveStarted.resolve(options?.signal)
        return inactiveHold.promise
      })
      service.setInactiveCodexAccountsResolver(() => [
        { id: 'codex-2', resolveHome: () => ({ kind: 'ready', managedHomePath: '/codex-2' }) }
      ])
      const pendingInactive = service.fetchInactiveCodexAccountsOnOpen()
      const inactiveSignal = await inactiveStarted.promise
      policyState.disabledTuiAgents = ['claude', 'claude-agent-teams', 'codex']
      service.reconcileProviderUsage()
      expect(inactiveSignal?.aborted).toBe(true)
      inactiveHold.resolve(okReading('codex', 40))
      await pendingInactive
    } finally {
      service.stop()
    }
  })

  it('queues a follow-up refresh when a provider is re-enabled mid-cycle and preserves visible desktop Cursor/managed accounts', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: ['claude', 'claude-agent-teams', 'cursor'],
      statusBarVisible: true,
      statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS],
      claudeManagedAccounts: [],
      codexManagedAccounts: [{ id: 'codex-1' }]
    }
    const win = createMockWindow(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the BrowserWindow surface attach() uses.
    service.attach(win as unknown as BrowserWindow)
    wirePolicy(service, policyState)

    try {
      // Visible desktop Cursor IDE usage still fetches when cursor CLI is disabled.
      const kimiGate = Promise.withResolvers<ProviderRateLimits>()
      vi.mocked(fetchKimiRateLimits).mockImplementationOnce(() => kimiGate.promise)
      const inFlight = service.refresh()
      await vi.advanceTimersByTimeAsync(0)

      // Re-enabling Claude while the full cycle is in flight queues a follow-up cycle and keeps it enabled.
      policyState.disabledTuiAgents = ['cursor']
      service.reconcileProviderUsage()
      kimiGate.resolve(okReading('kimi', 44))
      await inFlight
      await vi.advanceTimersByTimeAsync(0)

      const settled = await service.getState()
      expect(settled.cursor?.session?.usedPercent).toBe(77)
      expect(settled.claude?.session?.usedPercent).toBe(11)
      expect(fetchActiveClaudeRateLimits).toHaveBeenCalledTimes(1)
    } finally {
      service.stop()
    }
  })

  it('keeps configured-only negative skips across paired reconnects and preserves Retry-After and Codex switch attribution', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: ['opencode', 'opencode2', 'zcode'],
      statusBarVisible: false
    }
    service.setOpenCodeGoConfigResolver(
      () => ({ sessionCookie: '', workspaceIdOverride: '' }),
      async () => ''
    )
    service.setZcodePlanConfigResolver(async () => ({ site: 'zai', apiKey: '' }))
    service.setCodexHomePathResolver(async () => ({ kind: 'ready', codexHomePath: '/codex-a' }))
    wirePolicy(service, policyState)

    try {
      // Populate a Claude reading with an active Retry-After and a Codex reading on account A.
      vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce({
        ...okReading('claude', 100),
        usageMetadata: { retryAtMs: START_MS + 600_000 }
      })
      const firstViewer = service.addUsageViewer()
      await service.refreshIfStale()
      expect(service.usageReadingAccount('codex')?.home).toBe('/codex-a')
      firstViewer()

      // 10 paired reconnects within MIN_REFETCH_MS with absent OpenCode/ZCode credentials must refetch nothing.
      vi.mocked(fetchActiveClaudeRateLimits).mockClear()
      vi.mocked(fetchCodexRateLimits).mockClear()
      vi.mocked(fetchKimiRateLimits).mockClear()
      for (let i = 0; i < 10; i++) {
        const release = service.addUsageViewer()
        await service.refreshIfStale()
        release()
      }
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
      expect(fetchCodexRateLimits).not.toHaveBeenCalled()
      expect(fetchKimiRateLimits).not.toHaveBeenCalled()

      // Disabling Claude preserves its suspended Retry-After deadline and readable snapshot for native-chat recovery.
      policyState.disabledTuiAgents = [
        'claude',
        'claude-agent-teams',
        'codex',
        'opencode',
        'opencode2',
        'zcode'
      ]
      service.reconcileProviderUsage()
      expect(service.requestUsageReading('claude')).toBe(false)
      expect(service.usageReading('claude')?.session?.usedPercent).toBe(100)
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()

      // Switching Codex accounts while disabled clears the outgoing reading source so recovery can bootstrap B.
      await service.refreshForCodexAccountChange('a', { runtime: 'host', wslDistro: null })
      expect(service.usageReadingAccount('codex')).toBeNull()
    } finally {
      service.stop()
    }
  })

  it('supports dedicated refreshCursor/refreshOpenCodeGo, avoids no-op viewer queueing, and aborts target reads on disable', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: ['cursor', 'opencode', 'opencode2'],
      statusBarVisible: false
    }
    service.setOpenCodeGoConfigResolver(
      () => ({ sessionCookie: '', workspaceIdOverride: '' }),
      async () => ''
    )
    wirePolicy(service, policyState)

    try {
      // Dedicated explicit refreshes work for disabled+hidden Cursor and OpenCode Go while global refresh skips them.
      vi.mocked(fetchCursorRateLimits).mockResolvedValueOnce({
        ...okReading('cursor', 77),
        usageMetadata: { authProvenance: 'cursor-acct-a' }
      })
      const cursorState = await service.refreshCursor()
      expect(cursorState.cursor?.session?.usedPercent).toBe(77)
      expect(fetchCursorRateLimits).toHaveBeenCalledTimes(1)

      // Switching Cursor accounts when the new account fails must not keep the previous account's windows.
      vi.mocked(fetchCursorRateLimits).mockResolvedValueOnce({
        provider: 'cursor',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: '429',
        status: 'error',
        usageMetadata: { authProvenance: 'cursor-acct-b' }
      })
      const cursorSwitched = await service.refreshCursor()
      expect(cursorSwitched.cursor?.status).toBe('error')
      expect(cursorSwitched.cursor?.session).toBeNull()

      const opencodeState = await service.refreshOpenCodeGo()
      expect(opencodeState.opencodeGo?.session?.usedPercent).toBe(33)
      expect(fetchOpenCodeGoUsage).toHaveBeenCalledTimes(1)

      // Connecting a paired viewer mid-cycle when no provider policy changes must not queue a second full cycle.
      policyState.disabledTuiAgents = []
      policyState.statusBarVisible = true
      policyState.statusBarItems = [...DEFAULT_STATUS_BAR_ITEMS]
      service.reconcileProviderUsage()
      const holdKimi = Promise.withResolvers<ProviderRateLimits>()
      vi.mocked(fetchKimiRateLimits).mockClear()
      vi.mocked(fetchKimiRateLimits).mockImplementationOnce(() => holdKimi.promise)
      const inFlight = service.refresh()
      await vi.advanceTimersByTimeAsync(0)
      const releaseViewer = service.addUsageViewer()
      holdKimi.resolve(okReading('kimi', 44))
      await inFlight
      await vi.advanceTimersByTimeAsync(0)
      releaseViewer()
      expect(fetchKimiRateLimits).toHaveBeenCalledTimes(1)

      // Disabling Claude while readUsageForRuntimeTarget awaits auth preparation skips the fetcher.
      const prepGate = Promise.withResolvers<{
        envPatch: Record<string, string>
        provenance: string
        configDir: string
      }>()
      service.setClaudeAuthPreparationResolver(() => prepGate.promise)
      vi.mocked(fetchActiveClaudeRateLimits).mockClear()
      const targetRead = service.readUsageForRuntimeTarget(
        { runtime: 'host', wslDistro: null },
        ['claude'],
        () => ({ claude: null, codex: null })
      )
      await vi.advanceTimersByTimeAsync(0)
      policyState.disabledTuiAgents = ['claude', 'claude-agent-teams']
      service.reconcileProviderUsage()
      prepGate.resolve({ envPatch: {}, provenance: 'system', configDir: '/claude' })
      expect(await targetRead).toEqual({ claude: { accountId: null, reading: null } })
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
    } finally {
      service.stop()
    }
  })

  it('handles mid-preparation hide without poisoning configured-only skip and blocks enabled-to-configured-only downgrades', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: ['zcode'],
      statusBarVisible: true,
      statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS]
    }
    const authGate1 = Promise.withResolvers<{
      envPatch: Record<string, string>
      provenance: string
      configDir: string
    }>()
    service.setClaudeAuthPreparationResolver(() => authGate1.promise)
    service.setZcodePlanConfigResolver(async () => ({ site: 'zai', apiKey: 'saved-plan-key' }))
    service.setOpenCodeGoConfigResolver(
      () => ({ sessionCookie: '', workspaceIdOverride: '' }),
      async () => ''
    )
    wirePolicy(service, policyState)

    try {
      // Hiding ZCode during earlier preparation awaits must NOT cache a false negative skip.
      const cycle1 = service.refresh()
      await vi.advanceTimersByTimeAsync(0)
      policyState.statusBarVisible = false
      service.reconcileProviderUsage()
      authGate1.resolve({ envPatch: {}, provenance: 'system', configDir: '/claude' })
      await cycle1
      expect(fetchZcodeRateLimits).not.toHaveBeenCalled()

      // Re-showing ZCode restores automatic polling for the saved key without needing force.
      service.setClaudeAuthPreparationResolver(async () => ({
        envPatch: {},
        provenance: 'system',
        configDir: '/claude'
      }))
      policyState.statusBarVisible = true
      service.reconcileProviderUsage()
      const restored = await service.refreshIfStale()
      expect(restored.zcode?.session?.usedPercent).toBe(88)
      expect(fetchZcodeRateLimits).toHaveBeenCalledTimes(1)

      // Downgrading OpenCode Go from enabled -> configured-only mid-preparation with no saved key skips fetcher.
      const authGate2 = Promise.withResolvers<{
        envPatch: Record<string, string>
        provenance: string
        configDir: string
      }>()
      service.setClaudeAuthPreparationResolver(() => authGate2.promise)
      vi.mocked(fetchOpenCodeGoUsage).mockClear()
      const cycle2 = service.refresh()
      await vi.advanceTimersByTimeAsync(0)
      policyState.disabledTuiAgents = ['zcode', 'opencode', 'opencode2']
      service.reconcileProviderUsage()
      authGate2.resolve({ envPatch: {}, provenance: 'system', configDir: '/claude' })
      await cycle2
      expect(fetchOpenCodeGoUsage).not.toHaveBeenCalled()
    } finally {
      service.stop()
    }
  })

  it('keeps Claude usage enabled while claude-agent-teams is enabled and disables it only when both are disabled', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: ['claude'],
      statusBarVisible: false
    }
    wirePolicy(service, policyState)

    try {
      const enabledByTeams = await service.refreshIfStale()
      expect(enabledByTeams.claude?.session?.usedPercent).toBe(11)
      expect(fetchActiveClaudeRateLimits).toHaveBeenCalledTimes(1)

      vi.mocked(fetchActiveClaudeRateLimits).mockClear()
      policyState.disabledTuiAgents = ['claude', 'claude-agent-teams']
      service.reconcileProviderUsage()
      const bothDisabled = await service.refresh()
      expect(bothDisabled.claude?.status).toBe('unavailable')
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
    } finally {
      service.stop()
    }
  })

  it('enables Antigravity usage by default and respects disabled/hidden policy', async () => {
    const service = new RateLimitService()
    const policyState: PolicyHarnessState = {
      disabledTuiAgents: [],
      statusBarVisible: true,
      statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS]
    }
    wirePolicy(service, policyState)

    try {
      await service.refresh()
      await vi.waitFor(async () => {
        expect((await service.getState()).antigravity?.session?.usedPercent).toBe(15)
      })
      expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)

      vi.mocked(fetchAntigravityRateLimits).mockClear()
      policyState.statusBarItems = DEFAULT_STATUS_BAR_ITEMS.filter((item) => item !== 'antigravity')
      service.reconcileProviderUsage()
      const hidden = await service.refresh()
      expect(hidden.antigravity?.status).toBe('unavailable')
      expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()

      // Paired/remote viewers must not override an explicitly hidden Antigravity status bar item.
      const releaseHiddenViewer = service.addUsageViewer()
      try {
        const watchedHidden = await service.refreshIfStale()
        expect(watchedHidden.antigravity?.status).toBe('unavailable')
        expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()

        const refreshedHidden = await service.refresh()
        expect(refreshedHidden.antigravity?.status).toBe('unavailable')
        expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()
      } finally {
        releaseHiddenViewer()
      }

      const explicit = await service.refreshAntigravity()
      expect(explicit.antigravity?.session?.usedPercent).toBe(15)
      expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)

      // With the Antigravity item still enabled, hiding the local status bar stops local polls
      // while still serving paired/remote viewers.
      vi.mocked(fetchAntigravityRateLimits).mockClear()
      policyState.statusBarItems = [...DEFAULT_STATUS_BAR_ITEMS]
      policyState.statusBarVisible = false
      service.reconcileProviderUsage()
      const localBarHidden = await service.refresh()
      expect(localBarHidden.antigravity?.status).toBe('unavailable')
      expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()

      const releaseVisibleViewer = service.addUsageViewer()
      try {
        // Past MIN_REFETCH_MS, a paired viewer refreshes Antigravity even when the local bar is hidden.
        vi.advanceTimersByTime(5 * 60 * 1000)
        await service.refreshIfStale()
        await vi.waitFor(async () => {
          expect((await service.getState()).antigravity?.session?.usedPercent).toBe(15)
        })
        expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)

        // Hiding the Antigravity item while a paired viewer is connected aborts in-flight work.
        const started = Promise.withResolvers<AbortSignal | undefined>()
        const pendingFetch = Promise.withResolvers<ProviderRateLimits>()
        vi.mocked(fetchAntigravityRateLimits).mockImplementationOnce((options) => {
          started.resolve(options?.signal)
          return pendingFetch.promise
        })
        const inFlight = service.refresh()
        const signal = await started.promise
        policyState.statusBarItems = DEFAULT_STATUS_BAR_ITEMS.filter(
          (item) => item !== 'antigravity'
        )
        service.reconcileProviderUsage()
        expect(signal?.aborted).toBe(true)
        pendingFetch.resolve(okReading('antigravity', 91))
        await inFlight
        expect((await service.getState()).antigravity?.status).toBe('unavailable')
      } finally {
        releaseVisibleViewer()
      }
    } finally {
      service.stop()
    }
  })

  it('marks Kimi unavailable when disabled and Cursor unavailable when unchecked in the status bar', async () => {
    const service = new RateLimitService()
    wirePolicy(service, {
      disabledTuiAgents: ['kimi'],
      statusBarVisible: true,
      statusBarItems: DEFAULT_STATUS_BAR_ITEMS.filter((item) => item !== 'cursor')
    })

    try {
      const state = await service.refresh()
      expect(state.kimi?.status).toBe('unavailable')
      expect(state.cursor?.status).toBe('unavailable')
    } finally {
      service.stop()
    }
  })
})
