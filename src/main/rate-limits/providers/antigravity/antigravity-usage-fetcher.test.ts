import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { runProcess } from '@orca/process-host'
import { setDefaultProxySessionResolver } from '../../../network/electron-default-proxy-session'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'
import {
  ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS,
  ANTIGRAVITY_USAGE_PROXY_PROBE_URLS
} from './antigravity-usage-command'

afterEach(() => {
  setDefaultProxySessionResolver(null)
})

const hostProbe = {
  resolveEnvironment: async () => ({ PATH: '/usr/bin', NO_PROXY: 'corp.internal' }),
  checkCredentialPresence: async () => 'present' as const,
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
      checkCredentialPresence: async () => 'present',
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

it('skips spawning agy on a signed-out host and resumes once a credential file appears', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'agy-signed-out-home-'))
  try {
    const spawned: string[][] = []
    const runCommand: typeof runProcess = async (spec) => {
      spawned.push([...(spec.args ?? [])])
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
      }
      return {
        code: 0,
        signal: null,
        stdout: `${okUsageEnvelope(0.66)}\n`,
        stderr: '',
        timedOut: false
      }
    }
    const env = {
      PATH: '/usr/bin',
      HOME: home,
      USERPROFILE: home,
      SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22'
    }

    const signedOut = await fetchAntigravityRateLimits({
      platform: process.platform,
      now: () => 1_700_000_000_000,
      resolveEnvironment: async () => env,
      resolveCommand: async () => '/usr/local/bin/agy',
      runCommand
    })

    expect(spawned).toEqual([])
    expect(signedOut.status).toBe('unavailable')
    expect(signedOut.usageMetadata?.failureKind).toBe('missing-credentials')

    // A stale keyring-fallback marker without an actual token file must still not spawn agy.
    const cacheDir = path.join(home, '.gemini', 'antigravity-cli', 'cache')
    await mkdir(cacheDir, { recursive: true })
    await writeFile(path.join(cacheDir, 'antigravity-keyring-unavailable'), '')
    const markerOnly = await fetchAntigravityRateLimits({
      platform: process.platform,
      now: () => 1_700_000_000_000,
      resolveEnvironment: async () => env,
      resolveCommand: async () => '/usr/local/bin/agy',
      runCommand
    })
    expect(spawned).toEqual([])
    expect(markerOnly.status).toBe('unavailable')
    expect(markerOnly.usageMetadata?.failureKind).toBe('missing-credentials')

    const tokenDir = path.join(home, '.gemini', 'antigravity-cli')
    await mkdir(tokenDir, { recursive: true })
    await writeFile(path.join(tokenDir, 'antigravity-oauth-token'), '{}')

    const signedIn = await fetchAntigravityRateLimits({
      platform: process.platform,
      now: () => 1_700_000_000_000,
      resolveEnvironment: async () => env,
      resolveCommand: async () => '/usr/local/bin/agy',
      runCommand
    })

    expect(signedIn.status).toBe('ok')
    expect(signedIn.weekly?.usedPercent).toBe(34)
    expect(spawned.some((args) => args.includes('/usage'))).toBe(true)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('skips spawning agy when the host keyring is locked or a WSL distro has no stored login', async () => {
  const hostSpawned: string[][] = []
  const locked = await fetchAntigravityRateLimits({
    ...hostProbe,
    checkCredentialPresence: async () => 'locked',
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand: async (spec) => {
      hostSpawned.push([...(spec.args ?? [])])
      return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
    }
  })

  expect(hostSpawned).toEqual([])
  expect(locked.status).toBe('unavailable')
  expect(locked.usageMetadata?.failureKind).toBe('keychain-unavailable')

  const wslScripts: string[] = []
  const wslLoginPaths: string[] = []
  const wslTimeouts: (number | undefined)[] = []
  const wslPrograms: (string | undefined)[] = []
  const wslSignedOut = await fetchAntigravityRateLimits({
    target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
    now: () => 1_700_000_000_000,
    isWslDistroRunning: async () => true,
    runWslCommand: async (spec) => {
      wslPrograms.push(spec.program)
      wslLoginPaths.push(spec.loginPath)
      wslTimeouts.push(spec.timeoutMs)
      if (spec.script) {
        wslScripts.push(spec.script)
        return { environmentResolved: true, code: 1, stdout: '', stderr: '', timedOut: false }
      }
      return {
        environmentResolved: true,
        code: 0,
        stdout: `${okUsageEnvelope(0.5)}\n`,
        stderr: '',
        timedOut: false
      }
    }
  })

  expect(wslPrograms).toEqual([undefined])
  expect(wslLoginPaths).toEqual(['preferred'])
  // At least 8s gives wsl-runner the full 4s login-env probe budget matching `agy -p /usage`.
  expect(wslTimeouts[0]).toBeGreaterThanOrEqual(8_000)
  expect(wslScripts).toHaveLength(1)
  expect(wslScripts[0]).toContain('antigravity-oauth-token')
  expect(wslScripts[0]).not.toContain('antigravity-keyring-unavailable')
  expect(wslSignedOut.status).toBe('unavailable')
  expect(wslSignedOut.usageMetadata?.failureKind).toBe('missing-credentials')

  // Unresolved login HOME must fail closed on both exit 0 and exit 1 without spawning `agy` or falsely reporting signed-out.
  for (const code of [0, 1]) {
    const programs: (string | undefined)[] = []
    const unresolved = await fetchAntigravityRateLimits({
      target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
      now: () => 1_700_000_000_000,
      isWslDistroRunning: async () => true,
      runWslCommand: async (spec) => {
        programs.push(spec.program)
        expect(spec.loginPath).toBe('preferred')
        return { environmentResolved: false, code, stdout: '', stderr: '', timedOut: false }
      }
    })
    expect(programs).toEqual([undefined])
    expect(unresolved.status).toBe('error')
    expect(unresolved.usageMetadata?.failureKind).toBe('cli-unavailable')
    expect(unresolved.error).toContain('login environment')
  }
})

it('resolves OS system proxy for agy /usage only and fails over through backup proxy then DIRECT on proxyconnect', async () => {
  const resolveProxy = vi.fn(
    async (_url: string) => 'PROXY 127.0.0.1:7890; PROXY 127.0.0.1:7891; DIRECT'
  )
  setDefaultProxySessionResolver(() => ({
    resolveProxy,
    setProxy: async () => {}
  }))

  const spawns: { args: readonly string[]; env?: NodeJS.ProcessEnv }[] = []
  let usageAttempts = 0
  const limits = await fetchAntigravityRateLimits({
    ...hostProbe,
    networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand: async (spec) => {
      spawns.push({ args: spec.args ?? [], env: spec.env })
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
      }
      usageAttempts += 1
      if (usageAttempts <= 2) {
        return {
          code: 1,
          signal: null,
          stdout: '',
          stderr: `proxyconnect tcp: dial tcp 127.0.0.1:${usageAttempts === 1 ? 7890 : 7891}: connect: connection refused`,
          timedOut: false
        }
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

  expect(limits.status).toBe('ok')
  expect(limits.weekly?.usedPercent).toBe(20)
  expect(resolveProxy.mock.calls.map(([url]) => url)).toEqual([
    ...ANTIGRAVITY_USAGE_PROXY_PROBE_URLS
  ])
  // --version stays unproxied; /usage tries primary, then backup, then direct.
  expect(spawns).toHaveLength(4)
  expect(spawns[0].env?.HTTPS_PROXY).toBeUndefined()
  expect(spawns[1].env?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
  expect(spawns[1].env?.NO_PROXY).toBe('corp.internal,localhost,127.0.0.1,::1')
  expect(spawns[2].env?.HTTPS_PROXY).toBe('http://127.0.0.1:7891')
  expect(spawns[3].env?.HTTPS_PROXY).toBeUndefined()
})

it('shares one deadline budget across proxy failover retries and stops when remaining budget is too small', async () => {
  setDefaultProxySessionResolver(() => ({
    resolveProxy: async () => 'PROXY 127.0.0.1:7890; PROXY 127.0.0.1:7891; DIRECT',
    setProxy: async () => {}
  }))

  let clock = 1_700_000_000_000
  const usageSpawns: { timeoutMs?: number | null; proxy?: string }[] = []
  const limits = await fetchAntigravityRateLimits({
    ...hostProbe,
    now: () => clock,
    networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand: async (spec) => {
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
      }
      usageSpawns.push({ timeoutMs: spec.timeoutMs, proxy: spec.env?.HTTPS_PROXY })
      // First blackholed proxy burns 20s (--print-timeout 20s); second burns 8s, leaving only 2s.
      clock += usageSpawns.length === 1 ? 20_000 : 8_000
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'proxyconnect tcp: dial tcp 127.0.0.1:7890: i/o timeout',
        timedOut: false
      }
    }
  })

  expect(limits.status).toBe('error')
  expect(usageSpawns).toEqual([
    { timeoutMs: 30_000, proxy: 'http://127.0.0.1:7890' },
    { timeoutMs: 10_000, proxy: 'http://127.0.0.1:7891' }
  ])
})

it('does not retry proxy failover when the first attempt already spent a model turn or triggered sign-in', async () => {
  setDefaultProxySessionResolver(() => ({
    resolveProxy: async () => 'PROXY 127.0.0.1:7890; DIRECT',
    setProxy: async () => {}
  }))

  let usageSpawns = 0
  const signInResult = await fetchAntigravityRateLimits({
    ...hostProbe,
    networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand: async (spec) => {
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
      }
      usageSpawns += 1
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr:
          'Authentication required. Please visit the URL https://example.com\nproxyconnect tcp: EOF',
        timedOut: false
      }
    }
  })

  expect(usageSpawns).toBe(1)
  expect(signInResult.status).toBe('unavailable')
  expect(signInResult.usageMetadata?.retryAtMs).toBe(ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS)

  // Isolate the process-lifetime host latch in a fresh module graph so other host tests stay unaffected.
  vi.resetModules()
  const freshProxySession = await import('../../../network/electron-default-proxy-session')
  const freshFetcher = await import('./antigravity-usage-fetcher')
  freshProxySession.setDefaultProxySessionResolver(() => ({
    resolveProxy: async () => 'PROXY 127.0.0.1:7890; DIRECT',
    setProxy: async () => {}
  }))
  try {
    let modelTurnSpawns = 0
    const runCommand: typeof runProcess = async (spec) => {
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
      }
      modelTurnSpawns += 1
      return modelTurnSpawns === 1
        ? {
            code: 1,
            signal: null,
            stdout: `${JSON.stringify({ status: 'SUCCESS', num_turns: 1 })}\n`,
            stderr: 'proxyconnect tcp: dial tcp 127.0.0.1:7890: connect: connection refused',
            timedOut: false
          }
        : {
            code: 1,
            signal: null,
            stdout: '',
            stderr: 'fallback without model turn',
            timedOut: false
          }
    }

    const first = await freshFetcher.fetchAntigravityRateLimits({
      ...hostProbe,
      networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
      resolveCommand: async () => '/usr/local/bin/agy',
      runCommand
    })
    expect(modelTurnSpawns).toBe(1)
    expect(first.status).toBe('unavailable')
    expect(first.error).toContain('answers `/usage` as a prompt')

    const second = await freshFetcher.fetchAntigravityRateLimits({
      ...hostProbe,
      networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
      resolveCommand: async () => '/usr/local/bin/agy',
      runCommand
    })
    expect(modelTurnSpawns).toBe(1)
    expect(second.status).toBe('unavailable')
  } finally {
    freshProxySession.setDefaultProxySessionResolver(null)
  }
})

it('surfaces HTTP 407 proxy auth errors without bypassing proxy or blaming Google sign-in, and fails closed on strict SOCKS4', async () => {
  setDefaultProxySessionResolver(() => ({
    resolveProxy: async () => 'PROXY corp.example:8080; DIRECT',
    setProxy: async () => {}
  }))

  let usageAttempts = 0
  const authFailed = await fetchAntigravityRateLimits({
    ...hostProbe,
    networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand: async (spec) => {
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
      }
      usageAttempts += 1
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'proxyconnect tcp: HTTP 407 Proxy Authentication Required',
        timedOut: false
      }
    }
  })

  expect(usageAttempts).toBe(1)
  expect(authFailed.status).toBe('error')
  expect(authFailed.usageMetadata?.failureKind).toBe('network')
  expect(authFailed.error).toContain('407')
  expect(authFailed.error).not.toContain('Sign in')

  // Strict unsupported SOCKS4 system proxy fails closed without spawning agy /usage directly.
  setDefaultProxySessionResolver(() => ({
    resolveProxy: async () => 'SOCKS 127.0.0.1:1080',
    setProxy: async () => {}
  }))
  const socksUsageSpawns: string[][] = []
  const unsupported = await fetchAntigravityRateLimits({
    ...hostProbe,
    networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand: async (spec) => {
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
      }
      socksUsageSpawns.push([...(spec.args ?? [])])
      return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
    }
  })

  expect(socksUsageSpawns).toEqual([])
  expect(unsupported.status).toBe('error')
  expect(unsupported.usageMetadata?.failureKind).toBe('network')
  expect(unsupported.error).toContain('SOCKS4/QUIC')
})

it('latches unsupported /usage on billed model-turn stdout even if cancelled concurrently', async () => {
  const controller = new AbortController()
  let usageSpawns = 0
  const runCommand: typeof runProcess = async (spec) => {
    if (spec.args?.[0] === '--version') {
      return { code: 0, signal: null, stdout: '1.5.15\n', stderr: '', timedOut: false }
    }
    usageSpawns += 1
    controller.abort()
    return {
      code: 0,
      signal: null,
      stdout: `${JSON.stringify({ status: 'SUCCESS', num_turns: 1 })}\n`,
      stderr: '',
      timedOut: false
    }
  }

  // Use a dedicated WSL distro key so the process-lifetime latch stays isolated to this test.
  const first = await fetchAntigravityRateLimits({
    target: { runtime: 'wsl', wslDistro: 'AbortLatchTestDistro' },
    signal: controller.signal,
    isWslDistroRunning: async () => true,
    runWslCommand: async (spec) => {
      if (spec.script) {
        return { environmentResolved: true, code: 0, stdout: '', stderr: '', timedOut: false }
      }
      const res = await runCommand({ program: 'agy', args: spec.args ?? [] })
      return { ...res, environmentResolved: true }
    },
    now: () => 1_700_000_000_000
  })

  expect(first.status).toBe('unavailable')
  expect(first.error).toContain('answers `/usage` as a prompt')

  const second = await fetchAntigravityRateLimits({
    target: { runtime: 'wsl', wslDistro: 'AbortLatchTestDistro' },
    isWslDistroRunning: async () => true,
    runWslCommand: async () => {
      usageSpawns += 1
      return { environmentResolved: true, code: 0, stdout: '', stderr: '', timedOut: false }
    },
    now: () => 1_700_000_000_000
  })
  expect(second.status).toBe('unavailable')
  expect(usageSpawns).toBe(1)
})

it('routes isolated account /usage probes via usage-home + file-storage env with fail-closed proxy and zero fallbacks', async () => {
  const usageHome = '/tmp/orca-state/antigravity-accounts/profiles/acct-a/usage-home'
  const seenEnvs: NodeJS.ProcessEnv[] = []

  // 1. Bound proxy overrides shell/global proxy, sets isolated home & file-storage flags, and performs ZERO direct failover on failure.
  const failedProxied = await fetchAntigravityRateLimits({
    platform: 'linux',
    resolveEnvironment: async () => ({
      HOME: '/home/real-user',
      PATH: '/usr/local/bin',
      HTTP_PROXY: 'http://shell-proxy:8080',
      NO_PROXY: '*,evil-bypass.internal'
    }),
    networkProxySettings: { httpProxyUrl: 'http://global-proxy:8080', httpProxyBypassRules: '' },
    isolatedAccount: {
      accountId: 'acct-a',
      usageHomePath: usageHome,
      proxy: {
        kind: 'configured',
        proxyUrl: 'socks5h://u:s3cr3t@10.0.0.5:1080',
        bypassRules: ['.corp.local'],
        redacted: 'socks5h://***:***@10.0.0.5:1080'
      }
    },
    checkCredentialPresence: async ({ homePath }) => {
      expect(homePath).toBe(usageHome)
      return 'present'
    },
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand: async (spec) => {
      if (spec.args?.[0] === '--version') {
        return { code: 0, signal: null, stdout: '1.5.25\n', stderr: '', timedOut: false }
      }
      seenEnvs.push({ ...spec.env })
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'proxyconnect tcp: socks5h://u:s3cr3t@10.0.0.5:1080: connection refused',
        timedOut: false
      }
    },
    now: () => 1_700_000_000_000
  })

  // Strictly 1 attempt (zero fallback to direct or OS/global proxy) and credentials scrubbed from error text!
  expect(seenEnvs).toHaveLength(1)
  expect(seenEnvs[0]?.HOME).toBe(usageHome)
  expect(seenEnvs[0]?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
  expect(seenEnvs[0]?.AGY_ACP_FORCE_FILE_STORAGE).toBe('1')
  expect(seenEnvs[0]?.HTTP_PROXY).toBe('socks5h://u:s3cr3t@10.0.0.5:1080')
  expect(seenEnvs[0]?.ALL_PROXY).toBe('socks5h://u:s3cr3t@10.0.0.5:1080')
  expect(seenEnvs[0]?.NO_PROXY).toBe('localhost,127.0.0.1,::1,.corp.local')
  expect(failedProxied.status).toBe('error')
  expect(failedProxied.error).not.toContain('s3cr3t')

  // 2. Invalid stored account proxy fails closed immediately WITHOUT spawning agy at all.
  let spawnsOnInvalid = 0
  const invalidResult = await fetchAntigravityRateLimits({
    platform: 'linux',
    isolatedAccount: {
      accountId: 'acct-bad',
      usageHomePath: null,
      proxy: {
        kind: 'invalid',
        message: 'The proxy configured for this Antigravity account is invalid.'
      }
    },
    resolveCommand: async () => '/usr/local/bin/agy',
    runCommand: async () => {
      spawnsOnInvalid += 1
      return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
    },
    now: () => 1_700_000_000_000
  })
  expect(spawnsOnInvalid).toBe(0)
  expect(invalidResult.status).toBe('error')
  expect(invalidResult.usageMetadata?.failureKind).toBe('network')
  expect(invalidResult.error).toContain('invalid')
})
