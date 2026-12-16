import { spawnSync } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { buildPosixStdoutFence } from '../../../../shared/shell/launch/posix-stdout-fence'
import { setDefaultProxySessionResolver } from '../../../network/electron-default-proxy-session'
import { invalidateWslGuestEnvironment } from '../../../wsl/execution/wsl-guest-environment'
import * as wslMirroredNetworking from '../../../wsl/networking/wsl-mirrored-networking'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'
import { okUsageEnvelope } from './antigravity-usage-fetcher.test-fixture'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

afterEach(() => {
  setDefaultProxySessionResolver(null)
  invalidateWslGuestEnvironment(undefined, true)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('forwards Settings proxy env to WSL agy usage, rewriting loopback to the NAT host gateway and falling back to loopback on proxyconnect', async () => {
  const binDir = await mkdtemp(path.join(tmpdir(), 'agy-wsl-gw-bin-'))
  try {
    if (process.platform !== 'win32') {
      const unameBin = path.join(binDir, 'uname')
      const ipBin = path.join(binDir, 'ip')
      await writeFile(unameBin, '#!/bin/sh\necho 6.6.36.3-microsoft-standard-WSL2\n', 'utf8')
      await writeFile(
        ipBin,
        '#!/bin/sh\necho "default via 172.24.16.1%eth0 dev eth0 proto kernel"\n',
        'utf8'
      )
      await chmod(unameBin, 0o755)
      await chmod(ipBin, 0o755)
    }

    let gatewayProbes = 0
    const spawned: { args: readonly string[]; env?: Readonly<Record<string, string>> }[] = []
    let usageAttempts = 0
    const runWslCommand = async (spec: {
      script?: string
      args?: readonly string[]
      env?: Readonly<Record<string, string>>
    }) => {
      if (spec.script) {
        if (spec.script.includes('route=')) {
          gatewayProbes += 1
          if (process.platform !== 'win32') {
            const out = spawnSync('sh', ['-c', spec.script], {
              env: { PATH: `${binDir}:/usr/bin:/bin` },
              encoding: 'utf8'
            })
            return {
              environmentResolved: true,
              code: out.status,
              stdout: out.stdout,
              stderr: out.stderr,
              timedOut: false
            }
          }
          return {
            environmentResolved: true,
            code: 0,
            stdout: 'route=10.255.255.254\nresolv=8.8.8.8\nresolv=172.24.16.1\n',
            stderr: '',
            timedOut: false
          }
        }
        return { environmentResolved: true, code: 0, stdout: '', stderr: '', timedOut: false }
      }
      spawned.push({ args: spec.args ?? [], env: spec.env })
      if (spec.args?.[0] === '--version') {
        return {
          environmentResolved: true,
          code: 0,
          stdout: '1.5.32\n',
          stderr: '',
          timedOut: false
        }
      }
      usageAttempts += 1
      if (usageAttempts === 1) {
        return {
          environmentResolved: true,
          code: 1,
          stdout: '',
          stderr: 'proxyconnect tcp: dial tcp 172.24.16.1:7890: connect: connection refused',
          timedOut: false
        }
      }
      return {
        environmentResolved: true,
        code: 0,
        stdout: `${okUsageEnvelope(0.7)}\n`,
        stderr: '',
        timedOut: false
      }
    }

    const options = {
      target: { runtime: 'wsl' as const, wslDistro: 'Ubuntu' },
      platform: 'win32' as const,
      now: () => 1_700_000_000_000,
      isWslDistroRunning: async () => true,
      resolveEnvironment: async () => ({
        USERPROFILE: '/nonexistent-wsl-nat-profile',
        NO_PROXY: 'corp.internal'
      }),
      networkProxySettings: {
        httpProxyUrl: 'http://user:pw@127.0.0.1:7890',
        httpProxyBypassRules: 'localhost'
      },
      runWslCommand
    }

    const first = await fetchAntigravityRateLimits(options)
    expect(first.status).toBe('ok')
    expect(first.weekly?.usedPercent).toBe(30)
    expect(gatewayProbes).toBe(1)
    expect(spawned).toHaveLength(3)
    expect(spawned[0]?.env).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
    expect(spawned[1]?.env?.HTTPS_PROXY).toBe('http://user:pw@172.24.16.1:7890')
    expect(spawned[1]?.env?.https_proxy).toBe('http://user:pw@172.24.16.1:7890')
    expect(spawned[1]?.env?.NO_PROXY).toBe('corp.internal,localhost')
    expect(spawned[1]?.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
    expect(spawned[1]?.env?.USERPROFILE).toBeUndefined()
    expect(spawned[2]?.env?.HTTPS_PROXY).toBe('http://user:pw@127.0.0.1:7890')

    const second = await fetchAntigravityRateLimits(options)
    expect(second.status).toBe('ok')
    expect(gatewayProbes).toBe(1)
  } finally {
    await rm(binDir, { recursive: true, force: true })
  }
})

it('keeps loopback proxy URLs untouched on WSL mirrored networking without spawning a gateway probe', async () => {
  const profileDir = await mkdtemp(path.join(tmpdir(), 'agy-wsl-mirrored-'))
  try {
    await writeFile(
      path.join(profileDir, '.wslconfig'),
      '[wsl2]\r\nnetworkingMode=mirrored\r\n',
      'utf8'
    )
    const realReadMirrored = wslMirroredNetworking.readWslMirroredNetworking
    vi.spyOn(wslMirroredNetworking, 'readWslMirroredNetworking').mockImplementation((configPath) =>
      realReadMirrored(configPath, '10.0.26100')
    )

    const scripts: string[] = []
    const usageEnvs: (Readonly<Record<string, string>> | undefined)[] = []
    const limits = await fetchAntigravityRateLimits({
      target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
      platform: 'win32',
      now: () => 1_700_000_000_000,
      isWslDistroRunning: async () => true,
      resolveEnvironment: async () => ({ USERPROFILE: profileDir }),
      networkProxySettings: {
        httpProxyUrl: 'http://127.0.0.1:7890',
        httpProxyBypassRules: 'localhost,127.0.0.1'
      },
      runWslCommand: async (spec) => {
        if (spec.script) {
          scripts.push(spec.script)
          return { environmentResolved: true, code: 0, stdout: '', stderr: '', timedOut: false }
        }
        if (spec.args?.[0] === '--version') {
          return {
            environmentResolved: true,
            code: 0,
            stdout: '1.5.32\n',
            stderr: '',
            timedOut: false
          }
        }
        usageEnvs.push(spec.env)
        return {
          environmentResolved: true,
          code: 0,
          stdout: `${okUsageEnvelope(0.75)}\n`,
          stderr: '',
          timedOut: false
        }
      }
    })

    expect(limits.status).toBe('ok')
    expect(limits.weekly?.usedPercent).toBe(25)
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).not.toContain('route=')
    expect(usageEnvs).toEqual([
      expect.objectContaining({
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        https_proxy: 'http://127.0.0.1:7890',
        NO_PROXY: 'localhost,127.0.0.1',
        AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
      })
    ])
  } finally {
    await rm(profileDir, { recursive: true, force: true })
  }
})

it('resolves Windows OS system proxy with PAC failover and fails closed on strict SOCKS4 for WSL agy usage', async () => {
  setDefaultProxySessionResolver(() => ({
    resolveProxy: async () => 'PROXY 127.0.0.1:7890; PROXY 127.0.0.1:7891; DIRECT',
    setProxy: async () => {}
  }))

  const attemptedProxies: (string | undefined)[] = []
  const limits = await fetchAntigravityRateLimits({
    target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
    platform: 'win32',
    now: () => 1_700_000_000_000,
    isWslDistroRunning: async () => true,
    resolveEnvironment: async () => ({ USERPROFILE: '/nonexistent-wsl-pac-profile' }),
    networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
    runWslCommand: async (spec) => {
      if (spec.script) {
        return {
          environmentResolved: true,
          code: 0,
          stdout: spec.script.includes('route=') ? 'route=172.28.112.1\n' : '',
          stderr: '',
          timedOut: false
        }
      }
      if (spec.args?.[0] === '--version') {
        return {
          environmentResolved: true,
          code: 0,
          stdout: '1.5.32\n',
          stderr: '',
          timedOut: false
        }
      }
      attemptedProxies.push(spec.env?.HTTPS_PROXY)
      if (spec.env?.HTTPS_PROXY) {
        return {
          environmentResolved: true,
          code: 1,
          stdout: '',
          stderr: 'proxyconnect tcp: connect: connection refused',
          timedOut: false
        }
      }
      return {
        environmentResolved: true,
        code: 0,
        stdout: `${okUsageEnvelope(0.6)}\n`,
        stderr: '',
        timedOut: false
      }
    }
  })

  expect(limits.status).toBe('ok')
  expect(limits.weekly?.usedPercent).toBe(40)
  expect(attemptedProxies).toEqual([
    'http://172.28.112.1:7890',
    'http://172.28.112.1:7891',
    'http://127.0.0.1:7890',
    'http://127.0.0.1:7891',
    undefined
  ])

  setDefaultProxySessionResolver(() => ({
    resolveProxy: async () => 'SOCKS 127.0.0.1:1080',
    setProxy: async () => {}
  }))
  const socksUsageSpawns: (readonly string[])[] = []
  const unsupported = await fetchAntigravityRateLimits({
    target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
    platform: 'win32',
    now: () => 1_700_000_000_000,
    isWslDistroRunning: async () => true,
    resolveEnvironment: async () => ({ USERPROFILE: '/nonexistent-wsl-pac-profile' }),
    networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
    runWslCommand: async (spec) => {
      if (spec.script) {
        return { environmentResolved: true, code: 0, stdout: '', stderr: '', timedOut: false }
      }
      if (spec.args?.[0] === '--version') {
        return {
          environmentResolved: true,
          code: 0,
          stdout: '1.5.32\n',
          stderr: '',
          timedOut: false
        }
      }
      socksUsageSpawns.push(spec.args ?? [])
      return { environmentResolved: true, code: 0, stdout: '', stderr: '', timedOut: false }
    }
  })

  expect(socksUsageSpawns).toEqual([])
  expect(unsupported.status).toBe('error')
  expect(unsupported.usageMetadata?.failureKind).toBe('network')
  expect(unsupported.error).toContain('SOCKS4/QUIC')
})

it('leaves WSL agy unproxied when Settings bypass rules match Google endpoints and canonicalizes mixed-case Windows host proxy env', async () => {
  const bypassedEnvs: (Readonly<Record<string, string>> | undefined)[] = []
  let gatewayProbes = 0
  const bypassed = await fetchAntigravityRateLimits({
    target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
    platform: 'win32',
    now: () => 1_700_000_000_000,
    isWslDistroRunning: async () => true,
    resolveEnvironment: async () => ({ USERPROFILE: '/nonexistent-wsl-bypass-profile' }),
    networkProxySettings: {
      httpProxyUrl: 'http://127.0.0.1:7890',
      httpProxyBypassRules: '*.googleapis.com'
    },
    runWslCommand: async (spec) => {
      if (spec.script) {
        if (spec.script.includes('route=')) {
          gatewayProbes += 1
        }
        return { environmentResolved: true, code: 0, stdout: '', stderr: '', timedOut: false }
      }
      if (spec.args?.[0] === '--version') {
        return {
          environmentResolved: true,
          code: 0,
          stdout: '1.5.32\n',
          stderr: '',
          timedOut: false
        }
      }
      bypassedEnvs.push(spec.env)
      return {
        environmentResolved: true,
        code: 0,
        stdout: `${okUsageEnvelope(0.5)}\n`,
        stderr: '',
        timedOut: false
      }
    }
  })

  expect(bypassed.status).toBe('ok')
  expect(gatewayProbes).toBe(0)
  expect(bypassedEnvs).toEqual([{ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }])

  const hostInheritedEnvs: (Readonly<Record<string, string>> | undefined)[] = []
  const inherited = await fetchAntigravityRateLimits({
    target: { runtime: 'wsl', wslDistro: 'Ubuntu' },
    platform: 'win32',
    now: () => 1_700_000_000_000,
    isWslDistroRunning: async () => true,
    resolveEnvironment: async () => ({
      USERPROFILE: '/nonexistent-wsl-bypass-profile',
      Https_Proxy: 'http://127.0.0.1:7890'
    }),
    networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' },
    runWslCommand: async (spec) => {
      if (spec.script) {
        return {
          environmentResolved: true,
          code: 0,
          stdout: spec.script.includes('route=') ? 'route=172.24.16.1\n' : '',
          stderr: '',
          timedOut: false
        }
      }
      if (spec.args?.[0] === '--version') {
        return {
          environmentResolved: true,
          code: 0,
          stdout: '1.5.32\n',
          stderr: '',
          timedOut: false
        }
      }
      hostInheritedEnvs.push(spec.env)
      return {
        environmentResolved: true,
        code: 0,
        stdout: `${okUsageEnvelope(0.5)}\n`,
        stderr: '',
        timedOut: false
      }
    }
  })

  expect(inherited.status).toBe('ok')
  expect(hostInheritedEnvs).toEqual([
    {
      HTTPS_PROXY: 'http://172.24.16.1:7890',
      https_proxy: 'http://172.24.16.1:7890',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
    }
  ])
})

it('forwards proxy vars exported in the WSL guest login shell through WSLENV when Windows has no proxy', async () => {
  const processSpawns: { args: readonly string[]; env?: NodeJS.ProcessEnv }[] = []
  vi.mocked(runProcess).mockImplementation(async (spec) => {
    const args = spec.args ?? []
    processSpawns.push({ args, env: spec.env })
    const joined = args.join(' ')
    const markerMatch = /__ORCA_WSL_CAPTURE_BEGIN_[ '\\]*([A-Za-z0-9]+)__/.exec(joined)
    if (markerMatch) {
      const fence = buildPosixStdoutFence('true', 'WSL', markerMatch[1])
      const payload = [
        '/home/alice/.local/bin:/usr/bin:/bin',
        '/home/alice',
        '/usr/bin/env',
        'http://127.0.0.1:7890',
        'http://127.0.0.1:7890',
        '',
        '',
        'http://127.0.0.1:7890',
        'http://127.0.0.1:7890',
        'localhost,127.0.0.1',
        'localhost,127.0.0.1'
      ].join('\0')
      return {
        code: 0,
        signal: null,
        stdout: `${fence.beginMarker}${payload}${fence.endMarker}`,
        stderr: '',
        timedOut: false
      }
    }
    if (args.includes('--version')) {
      return { code: 0, signal: null, stdout: '1.5.32\n', stderr: '', timedOut: false }
    }
    if (args.includes('usage')) {
      return {
        code: 0,
        signal: null,
        stdout: `${okUsageEnvelope(0.8)}\n`,
        stderr: '',
        timedOut: false
      }
    }
    return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
  })

  const limits = await fetchAntigravityRateLimits({
    target: { runtime: 'wsl', wslDistro: 'GuestLoginProxyDistro' },
    platform: 'win32',
    now: () => 1_700_000_000_000,
    isWslDistroRunning: async () => true,
    resolveEnvironment: async () => ({ USERPROFILE: '/nonexistent-wsl-guest-profile' }),
    networkProxySettings: { httpProxyUrl: '', httpProxyBypassRules: '' }
  })

  expect(limits.status).toBe('ok')
  expect(limits.weekly?.usedPercent).toBe(20)
  const usageSpawn = processSpawns.find((entry) => entry.args.includes('usage'))
  expect(usageSpawn?.env?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
  expect(usageSpawn?.env?.https_proxy).toBe('http://127.0.0.1:7890')
  expect(usageSpawn?.env?.NO_PROXY).toBe('localhost,127.0.0.1')
  expect(usageSpawn?.env?.WSLENV).toContain('HTTPS_PROXY')
  expect(usageSpawn?.env?.WSLENV).toContain('https_proxy')
  expect(usageSpawn?.env?.WSLENV).toContain('NO_PROXY')
})
