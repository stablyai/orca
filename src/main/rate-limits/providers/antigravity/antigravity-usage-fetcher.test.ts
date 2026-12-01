import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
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

function okUsageEnvelope(remainingFraction = 0.5): string {
  return JSON.stringify({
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
                remaining_fraction: remainingFraction,
                reset_time: '2026-12-07T00:00:00Z',
                disabled: false
              }
            ]
          }
        ]
      }
    }
  })
}

it('discovers native Windows agy in LOCALAPPDATA when absent from PATH and scrubs lowercase updater env', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agy-win-discovery-'))
  try {
    const emptyBin = path.join(root, 'empty-bin')
    const localAppData = path.join(root, 'LocalAppData')
    const agyBinDir = path.join(localAppData, 'agy', 'bin')
    const agyExe = path.join(agyBinDir, 'agy.exe')
    await mkdir(emptyBin, { recursive: true })
    await mkdir(agyBinDir, { recursive: true })
    await writeFile(agyExe, '')

    const spawned: { program: string; env?: NodeJS.ProcessEnv }[] = []
    const limits = await fetchAntigravityRateLimits({
      platform: 'win32',
      now: () => 1_700_000_000_000,
      resolveEnvironment: async () => ({
        Path: emptyBin,
        LOCALAPPDATA: localAppData,
        USERPROFILE: path.join(root, 'Profile'),
        PATHEXT: '.exe;.cmd',
        agy_cli_disable_auto_update: 'false'
      }),
      runCommand: async (spec) => {
        spawned.push({ program: spec.program, env: spec.env })
        if (spec.args?.[0] === '--version') {
          return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
        }
        return {
          code: 0,
          signal: null,
          stdout: `${okUsageEnvelope(0.75)}\n`,
          stderr: '',
          timedOut: false
        }
      }
    })

    expect(limits.status).toBe('ok')
    expect(limits.weekly?.usedPercent).toBe(25)
    expect(spawned.map((entry) => entry.program)).toEqual([agyExe, agyExe])
    const env = spawned.at(-1)?.env
    expect(env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
    expect(env && 'agy_cli_disable_auto_update' in env).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('caches verified host agy --version by binary fingerprint and re-probes when replaced', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agy-version-cache-'))
  try {
    const agyPath = path.join(root, 'agy')
    await writeFile(agyPath, '#!/bin/sh\necho 1.5.15\n')
    await chmod(agyPath, 0o755)

    const invokedArgs: string[][] = []
    let reportedVersion = '1.5.15\n'
    const runCommand: typeof runProcess = async (spec) => {
      invokedArgs.push([...(spec.args ?? [])])
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: reportedVersion, stderr: '', timedOut: false }
      }
      return {
        code: 0,
        signal: null,
        stdout: `${okUsageEnvelope(0.6)}\n`,
        stderr: '',
        timedOut: false
      }
    }

    const first = await fetchAntigravityRateLimits({
      ...hostProbe,
      runCommand,
      resolveCommand: async () => agyPath
    })
    const second = await fetchAntigravityRateLimits({
      ...hostProbe,
      runCommand,
      resolveCommand: async () => agyPath
    })

    expect(first.status).toBe('ok')
    expect(second.status).toBe('ok')
    // Second read skips --version while the binary on disk is unchanged.
    expect(invokedArgs.filter((args) => args[0] === '--version')).toHaveLength(1)

    // Replacing the binary changes its stat fingerprint and triggers a fresh version check.
    reportedVersion = '1.0.0\n'
    await writeFile(agyPath, '#!/bin/sh\necho 1.0.0 # replaced binary\n')
    const afterReplace = await fetchAntigravityRateLimits({
      ...hostProbe,
      runCommand,
      resolveCommand: async () => agyPath
    })
    expect(invokedArgs.filter((args) => args[0] === '--version')).toHaveLength(2)
    expect(afterReplace.status).toBe('unavailable')
    expect(afterReplace.usageMetadata?.failureKind).toBe('usage-unavailable')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
