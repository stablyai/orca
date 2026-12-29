import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchClaudeOAuthUsage } from '../providers/claude/claude-oauth-usage-request'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/claude/claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({
    token: 'fresh-token',
    accessTokenExpiresAt: Date.parse('2026-11-28T13:00:00Z'),
    hasRefreshableCredentials: true,
    source: 'credentials-file'
  }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))
vi.mock('../providers/claude/claude-oauth-usage-request', () => ({
  fetchClaudeOAuthUsage: vi.fn()
}))
vi.mock('../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({
    accountUsagePreparation: (id: string) => ({
      configDir: `/accounts/${id}`,
      envPatch: { CLAUDE_CONFIG_DIR: `/accounts/${id}` },
      provenance: 'managed'
    })
  }),
  getClaudeWslProfileRouter: () => null
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => false }))

const start = Date.parse('2026-11-28T12:00:00Z')

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(fetchClaudeOAuthUsage).mockReset()
})

it('publishes an inactive account reading to usage listeners without empty batches', async () => {
  const service = new RateLimitService()
  service.setAccountUsageDeltasEnabled(() => true)
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValueOnce({
    provider: 'claude',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 90_000,
    error: null,
    status: 'ok'
  })
  const batches: { provider: string; accountId: string | null }[][] = []
  service.onUsageChange((updates) => {
    batches.push(updates.map(({ provider, accountId }) => ({ provider, accountId })))
  })

  try {
    await service.fetchInactiveClaudeAccountsOnOpen()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(batches.flat()).toContainEqual({ provider: 'claude', accountId: 'idle' })
    expect(batches.every((batch) => batch.length > 0)).toBe(true)
  } finally {
    service.stop()
  }
})

it('delivers inactive account readings covered by a snapshot while a window is attached', async () => {
  const service = new RateLimitService()
  service.setAccountUsageDeltasEnabled(() => true)
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'idle' }])
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => true,
    webContents: { send: vi.fn() }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attach uses only the window methods above.
  service.attach(window as unknown as BrowserWindow)
  vi.mocked(fetchClaudeOAuthUsage).mockResolvedValueOnce({
    provider: 'claude',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: start + 90_000,
    error: null,
    status: 'ok'
  })
  const batches: { provider: string; accountId: string | null }[][] = []
  service.onUsageChange((updates) => {
    batches.push(updates.map(({ provider, accountId }) => ({ provider, accountId })))
  })
  const waitForSnapshot = () =>
    new Promise<void>((resolve) => {
      const stop = service.onStateChange(() => {
        stop()
        resolve()
      })
    })

  try {
    const firstSnapshot = waitForSnapshot()
    await service.fetchInactiveClaudeAccountsOnOpen()
    await firstSnapshot
    const secondSnapshot = waitForSnapshot()
    service.evictInactiveClaudeCache('other')
    await secondSnapshot

    expect(batches.flat()).toContainEqual({ provider: 'claude', accountId: 'idle' })
    expect(batches.every((batch) => batch.length > 0)).toBe(true)
  } finally {
    service.stop()
  }
})
