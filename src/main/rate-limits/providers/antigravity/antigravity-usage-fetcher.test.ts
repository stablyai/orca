import type { ProcessResult } from '@orca/process-host/process-spec'
import { describe, expect, it } from 'vitest'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'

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

  it('passes agentDefaultEnv.antigravity proxy variables to a WSL guest usage probe', async () => {
    let usageEnv: NodeJS.ProcessEnv | undefined
    const result = await fetchAntigravityRateLimits({
      platform: 'win32',
      target: { runtime: 'wsl', wslDistro: 'OrcaProxyTestUbuntu' },
      isWslDistroRunning: async () => true,
      resolveEnvironment: async () => ({ PATH: 'C:\\Windows', USERPROFILE: 'C:\\Users\\qa' }),
      runWslCommand: async (spec) => {
        if (spec.script) {
          return {
            environmentResolved: true,
            code: 0,
            stdout: 'legacy',
            stderr: '',
            timedOut: false
          }
        }
        if (spec.args?.[0] === '--version') {
          return {
            environmentResolved: true,
            code: 0,
            stdout: VERSION_STDOUT,
            stderr: '',
            timedOut: false
          }
        }
        usageEnv = spec.env
        return {
          environmentResolved: true,
          code: 0,
          stdout: USAGE_STDOUT,
          stderr: '',
          timedOut: false
        }
      },
      networkProxySettings: {
        httpProxyUrl: '',
        httpProxyBypassRules: '',
        agentDefaultEnv: {
          antigravity: {
            HTTPS_PROXY: 'http://proxy.example:8787',
            HTTP_PROXY: 'http://proxy.example:8788',
            NO_PROXY: 'localhost'
          }
        }
      },
      now: () => 1_700_000_000_000
    })
    expect(result.status).toBe('ok')
    expect(usageEnv?.HTTPS_PROXY).toBe('http://proxy.example:8787')
    expect(usageEnv?.https_proxy).toBe('http://proxy.example:8787')
    expect(usageEnv?.HTTP_PROXY).toBe('http://proxy.example:8788')
    expect(usageEnv?.NO_PROXY).toBe('localhost')
  })
})
