import { describe, expect, it, vi } from 'vitest'
import type { runProcess } from '@orca/process-host'
import type { WslAntigravityRunner } from './antigravity-usage-credential-gate'
import { prepareHostAntigravityRunner } from './antigravity-usage-host-program'
import { prepareWslAntigravityRunner } from './antigravity-usage-wsl-program'

const USAGE_STDOUT =
  '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.8,"reset_time":"2026-12-12T00:00:00Z","disabled":false}]}]}}}\n'

async function probedUsageEnv(
  options: Parameters<typeof prepareHostAntigravityRunner>[1]
): Promise<NodeJS.ProcessEnv> {
  const observedEnvs: NodeJS.ProcessEnv[] = []
  const runCommand = vi.fn<typeof runProcess>(async (spec) => {
    observedEnvs.push(spec.env ?? {})
    return {
      code: 0,
      signal: null,
      stdout: USAGE_STDOUT,
      stderr: '',
      timedOut: false
    }
  })
  const runner = await prepareHostAntigravityRunner('agy', {
    platform: 'darwin',
    resolveEnvironment: async () => ({ PATH: '/usr/bin', HOME: '/Users/test' }),
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand,
    ...options
  })
  if (!runner) {
    throw new Error('expected an Antigravity host runner')
  }
  await runner.run(['usage', '--output-format', 'json'], 5_000)
  return observedEnvs[0] ?? {}
}

describe('prepareHostAntigravityRunner proxy env', () => {
  it('uses agentDefaultEnv.antigravity proxy env over the app-wide proxy', async () => {
    const env = await probedUsageEnv({
      networkProxySettings: {
        httpProxyUrl: 'http://127.0.0.1:8080',
        agentDefaultEnv: {
          antigravity: { HTTPS_PROXY: 'http://127.0.0.1:8787' }
        }
      }
    })

    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
    expect(env.https_proxy).toBe('http://127.0.0.1:8787')
  })

  it('keeps the app-wide proxy for HTTPS when agentDefaultEnv only sets HTTP_PROXY', async () => {
    const env = await probedUsageEnv({
      networkProxySettings: {
        httpProxyUrl: 'http://127.0.0.1:8080',
        agentDefaultEnv: {
          antigravity: { HTTP_PROXY: 'http://127.0.0.1:8787' }
        }
      }
    })

    expect(env.HTTP_PROXY).toBe('http://127.0.0.1:8787')
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:8080')
  })

  it('preserves agentDefaultEnv NO_PROXY bypass rules for usage hosts', async () => {
    const env = await probedUsageEnv({
      networkProxySettings: {
        httpProxyUrl: 'http://127.0.0.1:8080',
        agentDefaultEnv: {
          antigravity: { NO_PROXY: 'daily-cloudcode-pa.googleapis.com' }
        }
      }
    })

    expect(env.NO_PROXY).toContain('daily-cloudcode-pa.googleapis.com')
    expect(env.no_proxy).toContain('daily-cloudcode-pa.googleapis.com')
  })

  it('leaves usage on the app-wide proxy when agentDefaultEnv sets no proxy', async () => {
    const env = await probedUsageEnv({
      networkProxySettings: {
        httpProxyUrl: 'http://127.0.0.1:8080',
        agentDefaultEnv: {
          antigravity: { SOME_NON_PROXY_SETTING: '1' }
        }
      }
    })

    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:8080')
    expect(env.SOME_NON_PROXY_SETTING).toBeUndefined()
  })
})

describe('prepareWslAntigravityRunner proxy env', () => {
  it('uses agentDefaultEnv.antigravity proxy env over the host shell proxy', async () => {
    const observed: Readonly<Record<string, string>>[] = []
    const runWsl = vi.fn<WslAntigravityRunner>(async (spec) => {
      observed.push(spec.env ?? {})
      return {
        environmentResolved: true,
        code: 0,
        stdout: USAGE_STDOUT,
        stderr: '',
        timedOut: false
      }
    })
    const runner = prepareWslAntigravityRunner({
      command: 'agy',
      distro: 'OrcaTestAgentProxy',
      runWsl,
      cacheKeyRunner: {},
      platform: 'win32',
      resolveEnvironment: async () => ({
        USERPROFILE: 'C:\\Users\\test',
        PATH: 'C:\\Windows\\System32',
        HTTPS_PROXY: 'http://127.0.0.1:9999'
      }),
      networkProxySettings: {
        agentDefaultEnv: { antigravity: { HTTPS_PROXY: 'http://proxy.example:8787' } }
      }
    })

    const result = await runner.runUsage(['usage', '--output-format', 'json'], 5_000)
    expect(result.code).toBe(0)
    expect(observed).toHaveLength(1)
    expect(observed[0]?.HTTPS_PROXY).toBe('http://proxy.example:8787')
  })
})
