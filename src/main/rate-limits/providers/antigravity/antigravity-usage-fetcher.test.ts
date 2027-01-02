import type { ProcessResult } from '@orca/process-host/process-spec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { stampAttributedAntigravityReading } from '../../service/antigravity-reading-fetch'
import { applyStalePolicy } from '../../service/service-result-policy'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'
import {
  parseAntigravityUsageEnvelope,
  projectAntigravityUsageLimits
} from './antigravity-usage-response'

const VERSION_STDOUT = '1.5.26\n'
const USAGE_STDOUT =
  '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.8,"reset_time":"2026-12-12T00:00:00Z","disabled":false}]}]}}}\n'

const probeResult = (stdout: string): ProcessResult => ({
  code: 0,
  signal: null,
  stdout,
  stderr: '',
  timedOut: false
})

describe('Antigravity usage proxy env', () => {
  it('passes agentDefaultEnv.antigravity proxy variables to the host agy usage probe, layered over app proxy settings', async () => {
    const usageEnvs: NodeJS.ProcessEnv[] = []
    const runUsage = async (
      shellEnv: NodeJS.ProcessEnv,
      antigravityEnv: Record<string, string>,
      appProxyUrl = ''
    ): Promise<NodeJS.ProcessEnv> => {
      usageEnvs.length = 0
      const result = await fetchAntigravityRateLimits({
        platform: 'linux',
        resolveEnvironment: async () => shellEnv,
        resolveCommand: async () => '/usr/bin/agy',
        checkCredentialPresence: async () => 'present',
        runCommand: async (spec) => {
          if (spec.args?.[0] === '--version') {
            return probeResult(VERSION_STDOUT)
          }
          usageEnvs.push(spec.env ?? {})
          return probeResult(USAGE_STDOUT)
        },
        networkProxySettings: {
          httpProxyUrl: appProxyUrl,
          httpProxyBypassRules: '',
          agentDefaultEnv: { antigravity: antigravityEnv }
        },
        now: () => 1_700_000_000_000
      })
      expect(result.status).toBe('ok')
      expect(usageEnvs).toHaveLength(1)
      return usageEnvs[0]!
    }

    const inheritedShell = {
      PATH: '/usr/bin',
      HOME: '/home/qa',
      https_proxy: 'http://127.0.0.1:9999'
    }
    const agentEnv = await runUsage(
      inheritedShell,
      {
        HTTPS_PROXY: 'http://127.0.0.1:8787',
        HTTP_PROXY: 'http://127.0.0.1:8788',
        ALL_PROXY: 'socks5://127.0.0.1:1080',
        NO_PROXY: 'localhost,.local'
      },
      'http://127.0.0.1:8080'
    )
    expect(agentEnv.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
    expect(agentEnv.https_proxy).toBe('http://127.0.0.1:8787')
    expect(agentEnv.HTTP_PROXY).toBe('http://127.0.0.1:8788')
    expect(agentEnv.http_proxy).toBe('http://127.0.0.1:8788')
    expect(agentEnv.ALL_PROXY).toBe('socks5://127.0.0.1:1080')
    expect(agentEnv.NO_PROXY).toBe('localhost,.local')

    // An HTTP_PROXY-only override keeps the app-wide HTTPS_PROXY for agy's https:// endpoints (#77164).
    const layeredEnv = await runUsage(
      { PATH: '/usr/bin', HOME: '/home/qa' },
      { HTTP_PROXY: 'http://127.0.0.1:8788' },
      'http://127.0.0.1:8080'
    )
    expect(layeredEnv.HTTP_PROXY).toBe('http://127.0.0.1:8788')
    expect(layeredEnv.HTTPS_PROXY).toBe('http://127.0.0.1:8080')
  })
})

afterEach(() => {
  vi.useRealTimers()
})

it('keeps a stopped distro last reading for 30 minutes, and never another distro one', async () => {
  const now = 1_700_000_000_000
  vi.useFakeTimers({ toFake: ['Date'], now })
  const reason = "WSL didn't answer whether 'Made-Up' is running, so Orca left it alone."
  const refused = await fetchAntigravityRateLimits({
    platform: 'win32',
    target: { runtime: 'wsl', wslDistro: 'Made-Up' },
    stoppedReason: async () => reason,
    runWslCommand: async () => {
      throw new Error('a stopped distro must not run anything')
    }
  })
  const reading = (distro: string, minutesOld: number): ProviderRateLimits => ({
    provider: 'antigravity',
    session: null,
    weekly: { usedPercent: 20, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
    updatedAt: now - minutesOld * 60_000,
    error: null,
    status: 'ok',
    usageMetadata: { authProvenance: `wsl:${distro}:account:made-up` }
  })

  const kept = applyStalePolicy(refused, reading('made-up', 5))
  expect(kept).toMatchObject({ status: 'error', error: reason, weekly: { usedPercent: 20 } })
  expect(applyStalePolicy(refused, kept).weekly?.usedPercent).toBe(20)
  expect(applyStalePolicy(refused, reading('made-up', 31)).weekly).toBeNull()
  expect(applyStalePolicy(refused, reading('other', 5)).weekly).toBeNull()

  const unnamed = {
    ...reading('made-up', 5),
    usageMetadata: { authProvenance: 'wsl:made-up:accounts-unreadable' }
  }
  expect(applyStalePolicy(refused, unnamed).weekly).toBeNull()

  // Its saved account under 'WSL default distro': the reading's slot names no distro.
  const underDefault = (distro: string): ProviderRateLimits =>
    stampAttributedAntigravityReading(
      { ...reading(distro, 5), usageMetadata: { authProvenance: `wsl:${distro}` } },
      { runtime: 'wsl', wslDistro: null },
      { id: 'made-up', email: null }
    )
  expect(applyStalePolicy(refused, underDefault('made-up')).weekly?.usedPercent).toBe(20)
  expect(applyStalePolicy(refused, underDefault('other')).weekly).toBeNull()

  // Codex and Claude: Windows' default distro was another one when this was read.
  const codexFrom = (wslDistro: string): ProviderRateLimits => ({
    ...reading('made-up', 5),
    provider: 'codex',
    usageMetadata: { readingAccount: { accountId: null, runtime: 'wsl', wslDistro } }
  })
  const codexRefused: ProviderRateLimits = { ...refused, provider: 'codex', usageMetadata: {} }
  expect(applyStalePolicy(codexRefused, codexFrom('Made-Up')).weekly?.usedPercent).toBe(20)
  expect(applyStalePolicy(codexRefused, codexFrom('Alpha')).weekly).toBeNull()
})

describe('parseAntigravityUsageEnvelope disabled 5h buckets', () => {
  const envelope = (groups: unknown[]) => ({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups } }
  })
  const bucket = (id: string, window: 'weekly' | '5h', extra: Record<string, unknown> = {}) => ({
    id,
    name: window === '5h' ? 'Five Hour Limit Remaining' : 'Weekly Limit Remaining',
    window,
    ...extra
  })

  it('preserves a disabled 5h bucket as spent until its exhausted sibling weekly resets', () => {
    const geminiResetIso = '2026-12-20T00:00:00Z'
    const thirdPartyResetIso = '2026-12-19T12:00:00Z'
    const geminiReset = Date.parse(geminiResetIso)
    const thirdPartyReset = Date.parse(thirdPartyResetIso)
    const reading = parseAntigravityUsageEnvelope(
      envelope([
        {
          name: 'Gemini Models',
          buckets: [
            bucket('gemini-weekly', 'weekly', {
              remaining_fraction: 0,
              reset_time: geminiResetIso,
              disabled: false
            }),
            bucket('gemini-5h', '5h', {
              remaining_fraction: 1,
              reset_time: '1970-01-01T00:00:00Z',
              disabled: true
            })
          ]
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            bucket('3p-weekly', 'weekly', {
              remaining_fraction: 0,
              reset_time: thirdPartyResetIso,
              disabled: false
            }),
            bucket('3p-5h', '5h', { disabled: true })
          ]
        }
      ])
    )

    expect(
      reading?.buckets.map(({ id, name, usedPercent, windowMinutes, resetsAt }) => ({
        id,
        name,
        usedPercent,
        windowMinutes,
        resetsAt
      }))
    ).toEqual([
      {
        id: 'gemini-weekly',
        name: 'Gemini Models · Weekly',
        usedPercent: 100,
        windowMinutes: 10_080,
        resetsAt: geminiReset
      },
      {
        id: 'gemini-5h',
        name: 'Gemini Models · Five Hour',
        usedPercent: 100,
        windowMinutes: 300,
        resetsAt: geminiReset
      },
      {
        id: '3p-weekly',
        name: 'Claude and GPT models · Weekly',
        usedPercent: 100,
        windowMinutes: 10_080,
        resetsAt: thirdPartyReset
      },
      {
        id: '3p-5h',
        name: 'Claude and GPT models · Five Hour',
        usedPercent: 100,
        windowMinutes: 300,
        resetsAt: thirdPartyReset
      }
    ])
    expect(reading?.session).toEqual({
      usedPercent: 100,
      windowMinutes: 300,
      resetsAt: geminiReset,
      resetDescription: null
    })

    const afterReset = usageAfterReset(
      projectAntigravityUsageLimits(reading!, geminiReset - 3_600_000),
      geminiReset
    )
    expect(afterReset.buckets?.map(({ id, usedPercent }) => ({ id, usedPercent }))).toEqual([
      { id: 'gemini-weekly', usedPercent: 0 },
      { id: 'gemini-5h', usedPercent: 0 },
      { id: '3p-weekly', usedPercent: 0 },
      { id: '3p-5h', usedPercent: 0 }
    ])
    expect(afterReset.session?.usedPercent).toBe(0)
    expect(afterReset.weekly?.usedPercent).toBe(0)
  })

  it('drops a disabled 5h bucket when its own group weekly cap is not exhausted', () => {
    const reading = parseAntigravityUsageEnvelope(
      envelope([
        {
          name: 'Gemini Models',
          buckets: [
            bucket('gemini-weekly', 'weekly', {
              remaining_fraction: 0,
              reset_time: '2026-12-20T00:00:00Z'
            })
          ]
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            bucket('3p-weekly', 'weekly', {
              remaining_fraction: 0.8,
              reset_time: '2026-12-20T00:00:00Z'
            }),
            bucket('3p-5h', '5h', { remaining_fraction: 1, disabled: true })
          ]
        }
      ])
    )

    expect(
      reading?.buckets.map(({ id, name, usedPercent }) => ({ id, name, usedPercent }))
    ).toEqual([
      { id: 'gemini-weekly', name: 'Gemini Models', usedPercent: 100 },
      { id: '3p-weekly', name: 'Claude and GPT models', usedPercent: 20 }
    ])
    expect(reading?.session).toBeNull()
  })

  it('leaves weekly-only payloads without a 5h bucket unchanged even when spent', () => {
    const reading = parseAntigravityUsageEnvelope(
      envelope([
        {
          name: 'Gemini Models',
          buckets: [
            bucket('gemini-weekly', 'weekly', {
              remaining_fraction: 0,
              reset_time: '2026-12-20T00:00:00Z'
            })
          ]
        }
      ])
    )

    expect(reading?.buckets.map(({ id, usedPercent }) => ({ id, usedPercent }))).toEqual([
      { id: 'gemini-weekly', usedPercent: 100 }
    ])
    expect(reading?.session).toBeNull()
    expect(reading?.weekly?.usedPercent).toBe(100)
  })
})
