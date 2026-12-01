import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../shared/status-bar/status-bar-defaults'
import type { StatusBarItem } from '../../../shared/ui-chrome/ui-chrome-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { resolveProviderUsagePolicy } from '../../providers/accounts/provider-usage-policy'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { fetchCursorRateLimits } from '../providers/cursor/cursor-fetcher'
import { readCursorAuthSession } from '../providers/cursor/cursor-auth'
import { fetchGrokRateLimits } from '../providers/grok/grok-fetcher'
import { readGrokAuthSession } from '../providers/grok/grok-auth'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import { fetchMiniMaxRateLimits } from '../providers/minimax/minimax-fetcher'
import { fetchMuseRateLimits } from '../providers/muse/muse-usage-fetcher'
import { fetchOpenCodeGoUsage } from '../providers/opencode-go/opencode-go-usage-source-selection'
import { fetchZcodeRateLimits } from '../providers/zcode/zcode-usage-fetcher'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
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
vi.mock('../providers/zcode/zcode-usage-credentials', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../providers/zcode/zcode-usage-credentials')>()),
  isZcodeUsageCredentialCurrent: vi.fn(() => true)
}))
vi.mock('../providers/muse/muse-usage-fetcher', () => ({
  fetchMuseRateLimits: vi.fn()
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

export const START_MS = Date.parse('2026-11-30T12:00:00Z')

export function createMockWindow(focused = true) {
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

export type PolicyHarnessState = {
  disabledTuiAgents: TuiAgent[]
  statusBarVisible?: boolean
  statusBarItems?: StatusBarItem[]
  claudeManagedAccounts?: { id: string }[]
  codexManagedAccounts?: { id: string }[]
}

export function wirePolicy(service: RateLimitService, state: PolicyHarnessState) {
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

export function setUpUsageProviderReads(): void {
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
  })

  afterEach(() => {
    vi.useRealTimers()
  })
}

export {
  fetchActiveClaudeRateLimits,
  fetchAntigravityRateLimits,
  fetchInactiveClaudeAccountUsage,
  fetchCodexRateLimits,
  fetchCursorRateLimits,
  readCursorAuthSession,
  fetchGrokRateLimits,
  readGrokAuthSession,
  fetchKimiRateLimits,
  fetchMiniMaxRateLimits,
  fetchMuseRateLimits,
  fetchOpenCodeGoUsage,
  fetchZcodeRateLimits,
  isZcodeUsageCredentialCurrent,
  RateLimitService,
  okReading
}
