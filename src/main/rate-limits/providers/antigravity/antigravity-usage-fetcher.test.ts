import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { rememberManagedAgentRelease } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { stampAttributedAntigravityReading } from '../../service/antigravity-reading-fetch'
import {
  startInactiveAntigravityFetch,
  type InactiveAntigravityQueueHost
} from '../../service/service-inactive-antigravity'
import { applyStalePolicy } from '../../service/service-result-policy'
import {
  fetchAntigravityRateLimits,
  isAntigravityUsageRuntimeUnsupported,
  markAntigravityUsageRuntimeUnsupported
} from './antigravity-usage-fetcher'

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

  it('clears an unsupported /usage verdict when the host agy file or Orca copy changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-agy-latch-'))
    const bin = join(dir, 'agy')
    await writeFile(bin, 'v1', { mode: 0o755 })
    try {
      await markAntigravityUsageRuntimeUnsupported('host-test', bin)
      expect(await isAntigravityUsageRuntimeUnsupported('host-test')).toBe(true)

      // Installing or changing Orca's managed copy invalidates the latch.
      rememberManagedAgentRelease(
        'antigravity',
        join(dir, 'agent-runtimes', 'antigravity-cli', '1.6.7')
      )
      expect(await isAntigravityUsageRuntimeUnsupported('host-test')).toBe(false)

      // Re-latching holds while unchanged, and clears when the host agy binary changes in place.
      await markAntigravityUsageRuntimeUnsupported('host-test', bin)
      expect(await isAntigravityUsageRuntimeUnsupported('host-test')).toBe(true)
      await writeFile(bin, 'v2-updated', { mode: 0o755 })
      expect(await isAntigravityUsageRuntimeUnsupported('host-test')).toBe(false)

      // Saved-account passes skip reading the vault while host agy is latched, and resume after it changes.
      await markAntigravityUsageRuntimeUnsupported('host', bin)
      let savedReads = 0
      const host: InactiveAntigravityQueueHost = {
        target: () => ({ runtime: 'host', wslDistro: null }),
        recorder: () => ({
          readSnapshot: async () => ({
            login: null,
            accounts: [],
            selectedAccountId: null,
            activeAccountId: null,
            hasActiveLogin: false
          }),
          finish: async () => null,
          seedCachedUsage: async () => [],
          readInactiveCandidates: async () => {
            savedReads += 1
            return {
              accounts: [],
              selectedAccountId: null,
              activeAccountId: null,
              hasActiveLogin: false
            }
          },
          recordInactiveReadings: async () => null
        }),
        state: {
          inFlight: null,
          forceQueued: false,
          signInHolds: new Map(),
          lastReadAt: new Map(),
          readStatus: new Map(),
          inFlightProbes: new Map()
        },
        antigravityGeneration: () => 1,
        beginCycle: () => {
          const controller = new AbortController()
          return { controller, signal: controller.signal }
        },
        finishCycle: () => {},
        isStopped: () => false,
        isEnabled: () => true,
        isActiveLaneFetching: () => false,
        waitForActiveLaneIdle: async () => {},
        networkProxySettings: () => undefined,
        publishAccounts: () => {},
        publishCliLogin: () => {},
        publishReadStatus: () => {}
      }
      for (let i = 0; i < 3; i += 1) {
        await startInactiveAntigravityFetch(host, true)
      }
      expect(savedReads).toBe(0)

      await writeFile(bin, 'v3-updated-again', { mode: 0o755 })
      await startInactiveAntigravityFetch(host, true)
      expect(savedReads).toBe(1)
    } finally {
      rememberManagedAgentRelease('antigravity', null)
      await rm(dir, { recursive: true, force: true })
    }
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
