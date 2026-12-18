import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { readingNeedsSignIn } from '../../../../shared/agent-usage/rate-limits/usage-sign-out'
import type { UsageCopyTranslate } from '../../../../shared/agent-usage/status-copy/usage-copy-translate'
import { getProviderUsageErrorMessage } from '../../../../shared/agent-usage/status-copy/usage-error-copy'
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

it('blocks unified-session usage probes on agy < 1.5.30 (host and WSL) and allows 1.5.30+', async () => {
  const translate: UsageCopyTranslate = (_key, fallback, vars): string =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
      String(vars ? (Reflect.get(vars, name) ?? '') : '')
    )

  const probeHost = async (
    versionStdout: string,
    resolveSlot: () => Promise<'legacy' | 'unified'> = async () => 'unified'
  ) => {
    const spawned: string[][] = []
    let slotCalls = 0
    const limits = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveActiveSlot: async () => {
        slotCalls += 1
        return resolveSlot()
      },
      resolveCommand: async () => '/usr/local/bin/agy',
      runCommand: async (spec) => {
        spawned.push([...(spec.args ?? [])])
        if (spec.args?.[0] === '--version') {
          return { code: 0, signal: null, stdout: versionStdout, stderr: '', timedOut: false }
        }
        return {
          code: 0,
          signal: null,
          stdout: `${okUsageEnvelope(0.8)}\n`,
          stderr: '',
          timedOut: false
        }
      }
    })
    return { limits, spawned, slotCalls }
  }

  const stale = await probeHost('1.5.27\n')
  expect(stale.spawned).toEqual([['--version']])
  expect(stale.limits.status).toBe('unavailable')
  expect(stale.limits.usageMetadata?.failureKind).toBe('usage-unavailable')
  expect(stale.limits.error).toContain('1.5.30')
  expect(stale.limits.error).toContain('1.5.27')
  expect(stale.limits.error).toContain('agy update')
  expect(readingNeedsSignIn(stale.limits)).toBe(false)
  expect(getProviderUsageErrorMessage(stale.limits, translate)).toBe(stale.limits.error)
  expect(
    dueScheduledFailureRetryProviders({
      activeProviders: [{ provider: 'antigravity', limits: stale.limits }],
      isRetryAfterActive: () => false,
      shouldSkipAutomatedFetch: () => false,
      failureRetryDue: () => true
    })
  ).toEqual([])

  // Even when version is unreadable or < 1.1.11, unified sessions require agy 1.5.30.
  const unreadable = await probeHost('')
  expect(unreadable.spawned).toEqual([['--version']])
  expect(unreadable.limits.status).toBe('unavailable')
  expect(unreadable.limits.error).toContain('1.5.30')
  expect(unreadable.limits.error).not.toContain('1.1.11')
  expect(getProviderUsageErrorMessage(unreadable.limits, translate)).toBe(unreadable.limits.error)

  const preUsage = await probeHost('1.0.9\n')
  expect(preUsage.spawned).toEqual([['--version']])
  expect(preUsage.limits.status).toBe('unavailable')
  expect(preUsage.limits.error).toContain('1.5.30')
  expect(preUsage.limits.error).toContain('1.0.9')
  expect(preUsage.limits.error).toContain('agy update')
  expect(preUsage.limits.error).not.toContain('1.1.11')
  expect(getProviderUsageErrorMessage(preUsage.limits, translate)).toBe(preUsage.limits.error)

  // A unified sign-in completing between credential check and `agy usage` is caught before spawning usage.
  let hostPhase = 0
  const racedHost = await probeHost('1.5.29\n', async () => {
    hostPhase += 1
    return hostPhase === 1 ? 'legacy' : 'unified'
  })
  expect(racedHost.slotCalls).toBe(2)
  expect(racedHost.spawned).toEqual([['--version']])
  expect(racedHost.limits.status).toBe('unavailable')
  expect(racedHost.limits.usageMetadata?.failureKind).toBe('usage-unavailable')
  expect(racedHost.limits.error).toContain('1.5.30')
  expect(racedHost.limits.error).toContain('1.5.29')

  const updated = await probeHost('1.5.30\n')
  expect(updated.slotCalls).toBe(1)
  expect(updated.spawned).toEqual([['--version'], [...ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS]])
  expect(updated.limits.status).toBe('ok')
  expect(updated.limits.weekly?.usedPercent).toBe(20)

  if (process.platform === 'win32') {
    return
  }
  const home = await mkdtemp(path.join(tmpdir(), 'agy-wsl-unified-version-'))
  try {
    const cliDir = path.join(home, '.gemini', 'antigravity-cli')
    await mkdir(cliDir, { recursive: true })
    await writeFile(path.join(cliDir, 'antigravity-oauth-token'), '{}', { mode: 0o600 })

    const probeWsl = async (version: string, onVersion?: () => Promise<void>) => {
      const spawned: string[][] = []
      const limits = await fetchAntigravityRateLimits({
        target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
        now: () => 1_700_000_000_000,
        isWslDistroRunning: async () => true,
        runWslCommand: async (spec) => {
          if (spec.script) {
            const res = spawnSync('sh', ['-c', spec.script], {
              env: { HOME: home },
              encoding: 'utf8'
            })
            return {
              environmentResolved: true,
              code: res.status,
              stdout: res.stdout,
              stderr: res.stderr,
              timedOut: false
            }
          }
          spawned.push([...(spec.args ?? [])])
          if (spec.args?.[0] === '--version') {
            await onVersion?.()
            return {
              environmentResolved: true,
              code: 0,
              stdout: `${version}\n`,
              stderr: '',
              timedOut: false
            }
          }
          return {
            environmentResolved: true,
            code: 0,
            stdout: `${okUsageEnvelope(0.75)}\n`,
            stderr: '',
            timedOut: false
          }
        }
      })
      return { limits, spawned }
    }

    // WSL legacy -> unified transition during `--version` must block before spawning `agy usage`.
    const wslRaced = await probeWsl('1.5.29', async () => {
      await writeFile(path.join(cliDir, 'antigravity-oauth-token-unified'), '{}', { mode: 0o600 })
      await writeFile(path.join(cliDir, 'antigravity-oauth-token-unified-session'), '', {
        mode: 0o600
      })
    })
    expect(wslRaced.spawned).toEqual([['--version']])
    expect(wslRaced.limits.status).toBe('unavailable')
    expect(wslRaced.limits.usageMetadata?.failureKind).toBe('usage-unavailable')
    expect(wslRaced.limits.error).toContain('1.5.30')

    const wslStale = await probeWsl('1.5.29')
    expect(wslStale.spawned).toEqual([['--version']])
    expect(wslStale.limits.status).toBe('unavailable')
    expect(wslStale.limits.usageMetadata?.failureKind).toBe('usage-unavailable')
    expect(wslStale.limits.error).toContain('1.5.30')

    const wslUpdated = await probeWsl('1.5.30')
    expect(wslUpdated.spawned).toEqual([['--version'], [...ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS]])
    expect(wslUpdated.limits.status).toBe('ok')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
