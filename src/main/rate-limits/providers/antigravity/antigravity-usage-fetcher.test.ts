import { expect, it } from 'vitest'
import type { runProcess } from '@orca/process-host'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'
import { ANTIGRAVITY_USAGE_ARGS } from './antigravity-usage-command'

it('runs agy usage with auto-update disabled and maps its weekly model pools', async () => {
  const calls: Parameters<typeof runProcess>[0][] = []
  const runCommand: typeof runProcess = async (spec) => {
    calls.push(spec)
    return {
      code: 0,
      signal: null,
      stdout:
        spec.args?.[0] === '--version'
          ? 'agy 1.5.18\n'
          : JSON.stringify({
              status: 'SUCCESS',
              command: {
                name: 'usage',
                data: {
                  groups: [
                    {
                      name: 'Gemini Models',
                      buckets: [
                        {
                          id: 'gemini-weekly',
                          name: 'Weekly Limit Remaining',
                          window: 'weekly',
                          remaining_fraction: 0.75,
                          reset_time: '2026-12-01T00:00:00Z'
                        }
                      ]
                    },
                    {
                      name: 'Claude and GPT Models',
                      buckets: [
                        {
                          id: 'third-party-weekly',
                          name: 'Weekly Limit Remaining',
                          window: 'weekly',
                          remaining_fraction: 0.4,
                          reset_time: '2026-12-02T00:00:00Z'
                        }
                      ]
                    }
                  ]
                }
              }
            }),
      stderr: '',
      timedOut: false
    }
  }

  const limits = await fetchAntigravityRateLimits({
    runCommand,
    resolveCommand: async () => '/opt/agy/bin/agy',
    resolveEnvironment: async () => ({ PATH: '/opt/agy/bin' }),
    platform: 'linux',
    now: () => 42
  })

  expect(calls.map(({ program, args }) => ({ program, args }))).toEqual([
    { program: '/opt/agy/bin/agy', args: ['--version'] },
    { program: '/opt/agy/bin/agy', args: ANTIGRAVITY_USAGE_ARGS }
  ])
  expect(calls[1]?.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
  expect(limits).toMatchObject({
    provider: 'antigravity',
    status: 'ok',
    updatedAt: 42,
    weekly: { usedPercent: 60 },
    buckets: [
      { name: 'Gemini Models', usedPercent: 25, windowMinutes: 10_080 },
      { name: 'Claude and GPT Models', usedPercent: 60, windowMinutes: 10_080 }
    ]
  })
})

it('treats a valid disabled-only quota response as unavailable instead of malformed', async () => {
  const runCommand: typeof runProcess = async (spec) => ({
    code: 0,
    signal: null,
    stdout:
      spec.args?.[0] === '--version'
        ? 'agy 1.5.18\n'
        : JSON.stringify({
            status: 'SUCCESS',
            command: {
              name: 'usage',
              data: {
                groups: [
                  {
                    name: 'Gemini Models',
                    buckets: [{ id: 'unmetered', disabled: true }]
                  }
                ]
              }
            }
          }),
    stderr: '',
    timedOut: false
  })

  const limits = await fetchAntigravityRateLimits({
    runCommand,
    resolveCommand: async () => '/opt/agy/bin/agy',
    resolveEnvironment: async () => ({ PATH: '/opt/agy/bin' }),
    platform: 'linux'
  })

  expect(limits).toMatchObject({
    status: 'unavailable',
    usageMetadata: { failureKind: 'usage-unavailable' }
  })
})

it('latches model-turn evidence even when agy times out so polling cannot spend more quota', async () => {
  const calls: Parameters<typeof runProcess>[0][] = []
  const unsupportedUsageRuntimes = new Set<string>()
  const runCommand: typeof runProcess = async (spec) => {
    calls.push(spec)
    return spec.args?.[0] === '--version'
      ? { code: 0, signal: null, stdout: 'agy 1.5.18\n', stderr: '', timedOut: false }
      : {
          code: null,
          signal: null,
          stdout: JSON.stringify({ conversation_id: 'conversation', num_turns: 1 }),
          stderr: '',
          timedOut: true
        }
  }
  const options = {
    runCommand,
    resolveCommand: async () => '/opt/agy/bin/agy',
    resolveEnvironment: async () => ({ PATH: '/opt/agy/bin' }),
    platform: 'linux' as const,
    unsupportedUsageRuntimes
  }

  const first = await fetchAntigravityRateLimits(options)
  const second = await fetchAntigravityRateLimits(options)

  expect(first).toMatchObject({
    status: 'unavailable',
    usageMetadata: { failureKind: 'usage-unavailable' }
  })
  expect(second.error).toContain('stopped asking rather than spend quota')
  expect(calls).toHaveLength(2)
})
