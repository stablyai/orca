import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AntigravityAccountUsage } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  normalizeExternalUsageSources,
  resolveEffectiveUsageSource,
  type ExternalUsageSourcesSettings
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import { clearExternalUsageCacheForTests, parseExternalUsagePayload } from './external-usage-runner'
import {
  matchExternalUsageEntry,
  toExternalUsageErrorReading,
  toProviderRateLimitsFromExternal
} from './external-usage-types'

const fetchActiveClaudeRateLimitsMock = vi.hoisted(() => vi.fn())
const fetchCodexRateLimitsMock = vi.hoisted(() => vi.fn())

vi.mock('../claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: fetchActiveClaudeRateLimitsMock
}))
vi.mock('../codex/codex-fetcher', () => ({
  fetchCodexRateLimits: fetchCodexRateLimitsMock
}))

import { ExternalAntigravityUsage } from '../../service/external-antigravity-usage'
import { RateLimitService } from '../../service/rate-limit-service'

// Reset windows and staleness are judged against the clock, so the clock is pinned.
const FIXED_NOW = Date.UTC(2026, 5, 15, 12)

function buildAiUsagebarPayload(now = FIXED_NOW): string {
  const fetchedAt = new Date(now - 30_000).toISOString()
  const reset5h = new Date(now + 2 * 60 * 60 * 1000).toISOString()
  const reset7d = new Date(now + 24 * 60 * 60 * 1000).toISOString()
  const reset30d = new Date(now + 20 * 24 * 60 * 60 * 1000).toISOString()
  return JSON.stringify({
    entries: [
      {
        brand: 'anthropic',
        id: 'anthropic@pessoal',
        display_name: 'Claude · pessoal',
        status: 'ready',
        fetched_at: fetchedAt,
        plan: 'Claude Pro',
        metrics: [
          { label: 'Session (5h)', percent: 4, reset_at: reset5h, window_secs: 18000 },
          { label: 'Weekly (7d)', percent: 38, reset_at: reset7d, window_secs: 604800 },
          { label: 'Fable Weekly (7d)', percent: 12, reset_at: reset7d, window_secs: 604800 }
        ]
      },
      {
        brand: 'openai',
        id: 'openai@codex-1',
        display_name: 'Codex · codex-1',
        status: 'ready',
        fetched_at: fetchedAt,
        plan: 'ChatGPT Free',
        metrics: [{ label: 'Codex 5h', percent: 0, reset_at: reset30d, window_secs: 2592000 }]
      },
      {
        brand: 'openai',
        id: 'openai@codex-3',
        display_name: 'Codex · codex-3',
        status: 'ready',
        fetched_at: fetchedAt,
        plan: 'ChatGPT Plus',
        metrics: [
          { label: 'Codex 5h', percent: 17, reset_at: reset5h, window_secs: 18000 },
          { label: 'Codex weekly', percent: 42, reset_at: reset7d, window_secs: 604800 }
        ]
      },
      {
        brand: 'antigravity',
        id: 'custom:agy-kessia',
        display_name: 'Antigravity',
        status: 'ready',
        fetched_at: fetchedAt,
        plan: '',
        metrics: [
          { label: 'Gemini · semana', percent: 24, reset_at: reset7d, window_secs: 604800 },
          { label: 'Claude/GPT · semana', percent: 100, reset_at: reset7d, window_secs: 604800 },
          { label: 'Gemini · 5 horas', percent: 0, reset_at: reset5h, window_secs: 18000 }
        ]
      }
    ]
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW })
})

afterEach(() => {
  vi.useRealTimers()
  clearExternalUsageCacheForTests()
  fetchActiveClaudeRateLimitsMock.mockReset()
  fetchCodexRateLimitsMock.mockReset()
})

describe('external usage sources', () => {
  it('normalizes settings and resolves per-account overrides with inheritance', () => {
    const normalized = normalizeExternalUsageSources({
      claude: {
        mode: 'external',
        external: {
          command: '  my-tool  ',
          args: ['usage', '--json'],
          format: 'ai-usagebar',
          cacheTtlSeconds: 999
        },
        accounts: {
          b: { mode: 'native' },
          a: { mode: 'external', external: { command: '', accountSelector: 'pessoal' } }
        }
      },
      codex: {
        mode: 'external',
        external: { command: '   ' }
      }
    })
    const argv = normalizeExternalUsageSources({
      codex: {
        mode: 'external',
        external: { command: 'tool', args: ['--prefix', '', ' padded '] },
        accounts: { c1: { mode: 'external', external: { command: 'other', args: [] } } }
      }
    })
    // An argv value is never trimmed or dropped, and an explicit empty override does not inherit.
    expect(argv.codex?.external?.args).toEqual(['--prefix', '', ' padded '])
    const c1 = resolveEffectiveUsageSource(argv, 'codex', 'c1')
    expect(c1.mode === 'external' && c1.external.args).toEqual([])
    expect(normalized.codex).toBeUndefined()
    expect(normalized.claude?.external?.cacheTtlSeconds).toBe(600)
    expect(resolveEffectiveUsageSource(normalized, 'claude', 'b')).toEqual({ mode: 'native' })
    expect(resolveEffectiveUsageSource(normalized, 'claude', 'a')).toEqual({
      mode: 'external',
      external: {
        command: 'my-tool',
        args: ['usage', '--json'],
        format: 'ai-usagebar',
        accountSelector: 'pessoal',
        cacheTtlSeconds: 600,
        fallbackToNative: undefined
      }
    })
  })

  it('parses orca-v1 and ai-usagebar payloads without letting 3p overwrite gemini weekly', () => {
    const v1 = parseExternalUsagePayload(
      JSON.stringify({
        version: 1,
        entries: [
          {
            provider: 'claude',
            account: 'work',
            planType: 'pro',
            session: { usedPercent: 18, windowMinutes: 300 },
            weekly: { usedPercent: 52, windowMinutes: 10080 }
          }
        ]
      }),
      'orca-v1'
    )
    expect(v1).toHaveLength(1)
    expect(v1[0]?.session?.usedPercent).toBe(18)

    expect(() => parseExternalUsagePayload('not json', 'orca-v1')).toThrow(/not valid orca-v1 JSON/)
    expect(() => parseExternalUsagePayload('[]', 'ai-usagebar')).toThrow(/"entries" array/)
    // A labeled entry that matched nothing belongs to another account, even when it is the only one.
    expect(matchExternalUsageEntry(v1, { accountId: 'bob', email: 'bob@example.com' })).toBeNull()
    expect(matchExternalUsageEntry(v1, { accountId: null })?.accountLabel).toBe('work')

    const adapted = parseExternalUsagePayload(buildAiUsagebarPayload(), 'ai-usagebar')
    expect(adapted).toHaveLength(4)
    const c1 = adapted.find((e) => e.id === 'openai@codex-1')
    expect(c1?.session?.windowMinutes).toBe(43200)
    const kessia = adapted.find((e) => e.id === 'custom:agy-kessia')
    expect(kessia?.weekly?.usedPercent).toBe(24)
    expect(kessia?.buckets.find((b) => b.id === '3p-weekly')?.usedPercent).toBe(100)
  })

  it('rebuilds external Antigravity rows from each snapshot and drops vanished accounts', async () => {
    const snapshot = (rows: [string, number][]): string =>
      JSON.stringify({
        version: 1,
        entries: rows.map(([account, usedPercent]) => ({
          provider: 'antigravity',
          account,
          session: { usedPercent, windowMinutes: 300 }
        }))
      })
    let output = snapshot([['agy-a', 10]])
    const usage = new ExternalAntigravityUsage({
      resolveSource: () => ({ mode: 'external', external: { command: 'tool' } }),
      accountOverrideIds: () => [],
      readEntries: async () => ({ ok: true, entries: parseExternalUsagePayload(output) })
    })
    const percents = (rows: readonly AntigravityAccountUsage[]): [string, number | null][] =>
      rows.map((row) => [row.accountId, row.rateLimits?.session?.usedPercent ?? null])

    await usage.refresh([], {})
    let rows = usage.mergeAccounts([])
    expect(percents(rows)).toEqual([['external:agy-a', 10]])

    output = snapshot([['agy-a', 80]])
    await usage.refresh(rows, { force: true })
    rows = usage.mergeAccounts(rows)
    expect(percents(rows)).toEqual([['external:agy-a', 80]])

    output = snapshot([['agy-b', 5]])
    await usage.refresh(rows, { force: true })
    expect(percents(usage.mergeAccounts(rows))).toEqual([['external:agy-b', 5]])
  })

  it('never calls Claude OAuth when external, supports per-account native override, Codex fallback, and WSL Antigravity', async () => {
    const now = FIXED_NOW
    const entries = parseExternalUsagePayload(buildAiUsagebarPayload(now), 'ai-usagebar')
    const reset5hIso = new Date(now + 2 * 60 * 60 * 1000).toISOString()
    const service = new RateLimitService()

    const config: ExternalUsageSourcesSettings = {
      claude: {
        mode: 'external',
        external: { command: 'tool', format: 'ai-usagebar' },
        accounts: { pNative: { mode: 'native' } }
      },
      codex: {
        mode: 'external',
        external: { command: 'tool', format: 'ai-usagebar', fallbackToNative: true }
      },
      antigravity: {
        mode: 'external',
        external: { command: 'tool', format: 'ai-usagebar' }
      }
    }

    fetchActiveClaudeRateLimitsMock.mockResolvedValue({
      provider: 'claude',
      session: { usedPercent: 77, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: now,
      error: null,
      status: 'ok'
    })
    fetchCodexRateLimitsMock.mockResolvedValue({
      provider: 'codex',
      session: { usedPercent: 61, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt: now,
      error: null,
      status: 'ok'
    })

    let activeClaudeId = 'p1'
    service.setClaudeOAuthUsageEnabledResolver(() => true)
    service.setExternalUsageConfigResolver(() => config)
    service.setExternalAccountMetadataResolver((provider, id) => {
      if (provider === 'claude') {
        return id === 'p1' ? { displayName: 'pessoal' } : {}
      }
      return id === 'c3' ? { displayName: 'codex-3' } : { displayName: 'missing' }
    })
    service.setExternalUsageRunnerForTests({
      readProviderUsage: async (cfg, provider, hint, provenance) => {
        const subset = entries.filter((e) => e.provider === provider)
        const hit = matchExternalUsageEntry(subset, hint, cfg.accountSelector)
        return hit
          ? toProviderRateLimitsFromExternal(hit, hint, provenance, now)
          : toExternalUsageErrorReading(provider, 'no entry', hint, provenance, now)
      },
      readAntigravityEntries: async () => ({
        ok: true,
        entries: entries.filter((e) => e.provider === 'antigravity')
      })
    })
    service.setClaudeAuthPreparationResolver(async () => ({
      configDir: `/home/test/.claude-${activeClaudeId}`,
      runtime: 'wsl',
      wslDistro: 'Ubuntu',
      envPatch: { CLAUDE_CONFIG_DIR: `/home/test/.claude-${activeClaudeId}` },
      provenance: `profile:${activeClaudeId}:wsl:Ubuntu`,
      readingAccount: { accountId: activeClaudeId, runtime: 'wsl', wslDistro: 'Ubuntu' }
    }))
    service.setCodexHomePathResolver((target) => ({
      kind: 'ready',
      codexHomePath: '/home/test/.codex-3',
      readingAccount: {
        accountId: 'c3',
        runtime: target?.runtime ?? 'host',
        wslDistro: target?.wslDistro ?? null
      }
    }))
    service.setInactiveCodexAccountsResolver(() => [
      {
        id: 'missing',
        readingAccount: { accountId: 'missing', runtime: 'wsl', wslDistro: 'Ubuntu' },
        resolveHome: () => ({ kind: 'ready', managedHomePath: '/home/test/.codex-missing' })
      }
    ])
    service.setAntigravityFetchTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })

    // 1. Claude external account never hits OAuth and merges newer statusLine.
    await service.refreshClaudeForTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(fetchActiveClaudeRateLimitsMock).not.toHaveBeenCalled()
    service.ingestLiveClaudeRateLimits({
      configDir: '/home/test/.claude-p1',
      sessionId: 's1',
      fiveHour: { used_percentage: 29, resets_at: reset5hIso },
      sevenDay: null
    })
    await service.refreshClaudeForTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    let state = await service.getState()
    expect(state.claude?.session?.usedPercent).toBe(29)
    expect(state.claude?.weekly?.usedPercent).toBe(38)
    expect(fetchActiveClaudeRateLimitsMock).not.toHaveBeenCalled()

    // 2. Per-account native override uses native reader.
    activeClaudeId = 'pNative'
    await service.refreshClaudeForTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(fetchActiveClaudeRateLimitsMock).toHaveBeenCalledTimes(1)

    // 3. Codex active via external, inactive missing falls back to native.
    await service.refreshCodexForTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(fetchCodexRateLimitsMock).not.toHaveBeenCalled()
    await service.fetchInactiveCodexAccountsOnOpen(true)
    expect(fetchCodexRateLimitsMock).toHaveBeenCalledTimes(1)

    // 4. Antigravity external surfaces accounts on WSL target.
    await service.fetchInactiveAntigravityAccountsOnOpen(true)
    state = await service.getState()
    expect(state.codex?.weekly?.usedPercent).toBe(42)
    expect(
      state.inactiveCodexAccounts.find((a) => a.accountId === 'missing')?.rateLimits?.session
        ?.usedPercent
    ).toBe(61)
    expect(state.antigravityAccounts?.map((a) => a.accountId)).toContain(
      'external:custom:agy-kessia'
    )
  })
})
