import { expect, it } from 'vitest'
import { readingNeedsSignIn } from '../../../../shared/agent-usage/rate-limits/usage-sign-out'
import { dueScheduledFailureRetryProviders } from '../../service/service-poll-scheduler'
import {
  ANTIGRAVITY_USAGE_ARGS,
  ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS
} from './antigravity-usage-command'
import { ANTIGRAVITY_SILENT_AUTH_UNVERIFIED_REASON } from './antigravity-usage-error'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'
import { hostProbe, okUsageEnvelope } from './antigravity-usage-fetcher.test-fixture'

it('uses the agy usage subcommand on agy 1.5.22+ (host and WSL) and keeps -p /usage for older releases (#65208)', async () => {
  const cases: { version: string; expected: readonly string[] }[] = [
    { version: '1.5.21', expected: ANTIGRAVITY_USAGE_ARGS },
    { version: '1.5.22', expected: ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS },
    { version: '1.5.29', expected: ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS }
  ]

  for (const { version, expected } of cases) {
    const usageArgs: string[][] = []
    const limits = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => '/usr/local/bin/agy',
      runCommand: async (spec) => {
        if (spec.args?.[0] === '--version') {
          return { code: 0, signal: null, stdout: `${version}\n`, stderr: '', timedOut: false }
        }
        usageArgs.push([...(spec.args ?? [])])
        return {
          code: 0,
          signal: null,
          stdout: `${okUsageEnvelope(0.7)}\n`,
          stderr: '',
          timedOut: false
        }
      }
    })
    expect(limits.status).toBe('ok')
    expect(usageArgs).toEqual([[...expected]])
  }

  const wslUsageArgs: string[][] = []
  const wslLimits = await fetchAntigravityRateLimits({
    target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
    now: () => 1_700_000_000_000,
    isWslDistroRunning: async () => true,
    runWslCommand: async (spec) => {
      if (spec.script) {
        return { environmentResolved: true, code: 0, stdout: '', stderr: '', timedOut: false }
      }
      if (spec.args?.[0] === '--version') {
        return {
          environmentResolved: true,
          code: 0,
          stdout: '1.5.29\n',
          stderr: '',
          timedOut: false
        }
      }
      wslUsageArgs.push([...(spec.args ?? [])])
      return {
        environmentResolved: true,
        code: 0,
        stdout: `${okUsageEnvelope(0.6)}\n`,
        stderr: '',
        timedOut: false
      }
    }
  })
  expect(wslLimits.status).toBe('ok')
  expect(wslUsageArgs).toEqual([[...ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS]])
})

it('keeps ambiguous agy 1.5.22+ sign-in prose a retryable error without sign-in or failure retries (#65208)', async () => {
  const spawned: string[][] = []
  const unverified = await fetchAntigravityRateLimits({
    ...hostProbe,
    checkCredentialPresence: async () => 'present',
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand: async (spec) => {
      spawned.push([...(spec.args ?? [])])
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: '1.5.29\n', stderr: '', timedOut: false }
      }
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr:
          'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n',
        timedOut: false
      }
    }
  })

  expect(spawned).toEqual([['--version'], [...ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS]])
  expect(unverified.status).toBe('error')
  expect(unverified.error).toBe(ANTIGRAVITY_SILENT_AUTH_UNVERIFIED_REASON)
  expect(unverified.usageMetadata?.failureKind).toBe('usage-unavailable')
  expect(unverified.usageMetadata?.retryAtMs).toBeUndefined()
  expect(readingNeedsSignIn(unverified)).toBe(false)
  expect(
    dueScheduledFailureRetryProviders({
      activeProviders: [{ provider: 'antigravity', limits: unverified }],
      isRetryAfterActive: () => false,
      shouldSkipAutomatedFetch: () => false,
      failureRetryDue: () => true
    })
  ).toEqual([])
})

it('reports an agy 1.5.22+ missing quota summary like the empty groups of agy -p /usage, without failure retries', async () => {
  const readWith = (
    version: string,
    usage: { code: number; stdout: string; stderr: string }
  ): ReturnType<typeof fetchAntigravityRateLimits> =>
    fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => '/usr/local/bin/agy',
      runCommand: async (spec) =>
        spec.args?.[0] === '--version'
          ? { code: 0, signal: null, stdout: `${version}\n`, stderr: '', timedOut: false }
          : { ...usage, signal: null, timedOut: false }
    })

  const printModeEmptyGroups = await readWith('1.5.21', {
    code: 0,
    stdout: `${JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } })}\n`,
    stderr: ''
  })
  const subcommandNoQuota = await readWith('1.5.29', {
    code: 1,
    stdout: '',
    stderr: 'Error: no quota summary is available for this account\n'
  })

  expect(subcommandNoQuota).toEqual(printModeEmptyGroups)
  expect(
    dueScheduledFailureRetryProviders({
      activeProviders: [{ provider: 'antigravity', limits: subcommandNoQuota }],
      isRetryAfterActive: () => false,
      shouldSkipAutomatedFetch: () => false,
      failureRetryDue: () => true
    })
  ).toEqual([])
})
