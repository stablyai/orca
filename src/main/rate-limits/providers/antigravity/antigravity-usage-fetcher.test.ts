import { expect, it } from 'vitest'
import type { runProcess } from '@orca/process-host'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'
import { ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS } from './antigravity-usage-command'

const hostProbe = {
  resolveEnvironment: async () => ({ PATH: '/usr/bin', NO_PROXY: 'corp.internal' }),
  platform: 'darwin' as const,
  now: () => 1_700_000_000_000
}

it('parses grouped agy /usage envelopes and forwards Settings proxy env', async () => {
  const spawnedEnvs: (NodeJS.ProcessEnv | undefined)[] = []
  const runCommand: typeof runProcess = async (spec) => {
    spawnedEnvs.push(spec.env)
    if (spec.args?.[0] === '--version') {
      return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
    }
    const envelope = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.66,
                  reset_time: '2026-12-07T00:00:00Z',
                  disabled: false
                }
              ]
            }
          ]
        }
      }
    })
    return { code: 0, signal: null, stdout: `${envelope}\n`, stderr: '', timedOut: false }
  }

  const limits = await fetchAntigravityRateLimits({
    ...hostProbe,
    runCommand,
    resolveCommand: async () => '/usr/local/bin/agy',
    networkProxySettings: {
      httpProxyUrl: 'http://proxy.example:3128',
      httpProxyBypassRules: 'localhost'
    }
  })

  expect(limits.status).toBe('ok')
  expect(limits.weekly?.usedPercent).toBe(34)
  expect(limits.buckets).toEqual([
    expect.objectContaining({ name: 'Gemini models', group: 'Gemini models', usedPercent: 34 })
  ])
  const usageEnv = spawnedEnvs.at(-1)
  expect(usageEnv?.HTTPS_PROXY).toBe('http://proxy.example:3128')
  expect(usageEnv?.NO_PROXY).toBe('corp.internal,localhost')
  expect(usageEnv?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
})

it('holds automated polling when agy triggers interactive sign-in', async () => {
  const runCommand: typeof runProcess = async (spec) => {
    if (spec.args?.[0] === '--version') {
      return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
    }
    return {
      code: 1,
      signal: null,
      stdout: '',
      stderr: 'Authentication required. Please visit the URL https://example.com',
      timedOut: false
    }
  }

  const limits = await fetchAntigravityRateLimits({
    ...hostProbe,
    runCommand,
    resolveCommand: async () => '/usr/local/bin/agy'
  })

  expect(limits.status).toBe('unavailable')
  expect(limits.usageMetadata?.retryAtMs).toBe(ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS)
})

it('spawns nothing when agy is not on PATH', async () => {
  const spawned: string[] = []
  const limits = await fetchAntigravityRateLimits({
    ...hostProbe,
    runCommand: async (spec) => {
      spawned.push(spec.program)
      return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
    },
    resolveCommand: async () => null
  })

  expect(spawned).toEqual([])
  expect(limits.status).toBe('unavailable')
  expect(limits.usageMetadata?.failureKind).toBe('cli-unavailable')
})
