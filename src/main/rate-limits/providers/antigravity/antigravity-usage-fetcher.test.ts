import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import type { WslSpec } from '../../../wsl/execution/wsl-runner'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'

const VALID_USAGE_STDOUT =
  '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.75,"reset_time":"2026-12-12T00:00:00Z","disabled":false}]}]}}}\n'

const ok = (stdout: string) => ({
  code: 0,
  signal: null,
  stdout,
  stderr: '',
  timedOut: false
})

describe('fetchAntigravityRateLimits AGY_UNIFIED_LOGIN propagation', () => {
  it('passes AGY_UNIFIED_LOGIN=1 on host when activeSlot is unified from credential presence and omits for legacy', async () => {
    const runProbe = async (
      slot: 'unified' | 'legacy',
      baseEnv: NodeJS.ProcessEnv = { HOME: '/home/u', PATH: '/usr/bin' },
      platform: NodeJS.Platform = 'darwin'
    ) => {
      const calls: ProcessSpec[] = []
      const result = await fetchAntigravityRateLimits({
        platform,
        resolveEnvironment: async () => baseEnv,
        resolveCommand: async () => '/usr/bin/agy',
        checkCredentialPresence: async ({ onSlot }) => {
          onSlot?.(slot, false)
          return 'present'
        },
        runCommand: async (spec) => {
          calls.push(spec)
          return spec.args?.includes('--version') ? ok('agy 1.5.32\n') : ok(VALID_USAGE_STDOUT)
        },
        now: () => 1_700_000_000_000
      })
      expect(result.status).toBe('ok')
      return calls.find((call) => !call.args?.includes('--version'))!
    }

    const unifiedCall = await runProbe('unified')
    expect(unifiedCall.env?.AGY_UNIFIED_LOGIN).toBe('1')

    const legacyCall = await runProbe('legacy')
    expect(legacyCall.env?.AGY_UNIFIED_LOGIN).toBeUndefined()

    const explicitOffCall = await runProbe('unified', {
      HOME: '/home/u',
      PATH: '/usr/bin',
      AGY_UNIFIED_LOGIN: '0'
    })
    expect(explicitOffCall.env?.AGY_UNIFIED_LOGIN).toBe('0')

    const winEmptyVariantCall = await runProbe(
      'unified',
      { USERPROFILE: 'C:\\Users\\u', PATH: 'C:\\bin', agy_unified_login: '' },
      'win32'
    )
    expect(winEmptyVariantCall.env?.AGY_UNIFIED_LOGIN).toBe('1')
    expect('agy_unified_login' in (winEmptyVariantCall.env ?? {})).toBe(false)
  })

  it('uses activeSlot updated by beforeUsage on host', async () => {
    const calls: ProcessSpec[] = []
    const result = await fetchAntigravityRateLimits({
      platform: 'darwin',
      resolveEnvironment: async () => ({ HOME: '/home/u', PATH: '/usr/bin' }),
      resolveCommand: async () => '/usr/bin/agy',
      checkCredentialPresence: async ({ onSlot }) => {
        onSlot?.('legacy', false)
        return 'present'
      },
      beforeUsage: async () => ({ proceed: true, activeSlot: 'unified' }),
      runCommand: async (spec) => {
        calls.push(spec)
        return spec.args?.includes('--version') ? ok('agy 1.5.32\n') : ok(VALID_USAGE_STDOUT)
      },
      now: () => 1_700_000_000_000
    })

    expect(result.status).toBe('ok')
    const usageCall = calls.find((call) => !call.args?.includes('--version'))
    expect(usageCall?.env?.AGY_UNIFIED_LOGIN).toBe('1')
  })

  it('exports AGY_UNIFIED_LOGIN=1 in WSL POSIX sh when unified slot is active and leaves legacy unwrapped', async () => {
    const runWslProbe = async (slot: 'unified' | 'legacy') => {
      const specs: WslSpec[] = []
      const result = await fetchAntigravityRateLimits({
        target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
        platform: 'win32',
        isWslDistroRunning: async () => true,
        resolveEnvironment: async () => ({ USERPROFILE: 'C:\\Users\\u' }),
        runWslCommand: async (spec) => {
          specs.push(spec)
          if (spec.script?.includes('antigravity-oauth-token-unified-session')) {
            return { ...ok(slot), environmentResolved: true }
          }
          if (spec.args?.includes('--version')) {
            return { ...ok('agy 1.5.32\n'), environmentResolved: true }
          }
          return { ...ok(VALID_USAGE_STDOUT), environmentResolved: true }
        },
        now: () => 1_700_000_000_000
      })
      expect(result.status).toBe('ok')
      return specs.at(-1)!
    }

    const unifiedSpec = await runWslProbe('unified')
    expect(unifiedSpec.shell).toBe('sh')
    expect(unifiedSpec.script).toContain('AGY_UNIFIED_LOGIN=1')
    expect(unifiedSpec.args?.[0]).toBe('agy')

    if (process.platform !== 'win32') {
      // Execute the emitted POSIX sh wrapper directly to verify unset/empty -> '1' and explicit '0' -> '0'.
      const runSh = (guestEnv: NodeJS.ProcessEnv) =>
        execFileSync(
          '/bin/sh',
          ['-c', unifiedSpec.script!, '--', '/bin/sh', '-c', 'printf %s "${AGY_UNIFIED_LOGIN:-}"'],
          { env: guestEnv, encoding: 'utf8' }
        )
      expect(runSh({})).toBe('1')
      expect(runSh({ AGY_UNIFIED_LOGIN: '' })).toBe('1')
      expect(runSh({ AGY_UNIFIED_LOGIN: '   ' })).toBe('1')
      expect(runSh({ AGY_UNIFIED_LOGIN: '0' })).toBe('0')
      expect(runSh({ AGY_UNIFIED_LOGIN: 'false' })).toBe('false')
    }

    const legacySpec = await runWslProbe('legacy')
    expect(legacySpec.program).toBe('agy')
    expect(legacySpec.script).toBeUndefined()
  })
})
