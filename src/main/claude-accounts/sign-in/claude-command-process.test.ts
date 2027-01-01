import type * as ProcessHost from '@orca/process-host'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_CLI_NOT_FOUND_MESSAGE,
  CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '#shared/agent-accounts/claude/claude-sign-in-link'
import { readClaudeFolderLoginAsync } from './claude-account-folder'

const { spawnProcess, resolveClaudeCommand, readExitCode } = vi.hoisted(() => ({
  spawnProcess: vi.fn(),
  resolveClaudeCommand: vi.fn(),
  readExitCode: vi.fn<() => Promise<number | null | 'cli_missing' | 'cli_unrunnable'>>()
}))

vi.mock('@orca/process-host', () => ({ spawnProcess }))
vi.mock('../../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  refreshHostAgentBaseEnvironmentAfterMiss: async () => {}
}))
vi.mock('../../codex-cli/command', () => ({ resolveClaudeCommand }))
vi.mock('../../providers/shell-launch/windows/windows-interactive-login-spawn', () => ({
  buildWindowsHostInteractiveLoginSpawn: () => ({
    command: 'cmd.exe',
    args: [],
    stdio: 'ignore',
    windowsHide: true,
    cleanup: async () => {},
    getTerminationPid: () => null,
    waitForTerminationPid: async () => null,
    readExitCode
  })
}))

import { noteLaunchReleasesRecorded } from '../../managed-agent-cli/managed-agent-cli-registry'
import { signInReason } from '../../telemetry/sign-in-failure'
import { runClaudeCommandProcess } from './claude-command-process'

const host = await vi.importActual<typeof ProcessHost>('@orca/process-host')
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const roots: string[] = []

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-command-process-'))
  roots.push(dir)
  return dir
}

function runWindowsLogin(
  resolvedCommand: string,
  options: {
    resolveBaseEnvironment?: () => Promise<Record<string, string>>
    configPath?: string
    relayExitCode?: number | null | 'cli_missing' | 'cli_unrunnable'
    onSpawn?: (child: EventEmitter) => void
  } = {}
): Promise<string> {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  resolveClaudeCommand.mockReturnValue(resolvedCommand)
  readExitCode.mockResolvedValue(options.relayExitCode === undefined ? 1 : options.relayExitCode)
  spawnProcess.mockImplementationOnce(() => {
    const child = new EventEmitter()
    queueMicrotask(() => {
      if (options.onSpawn) {
        options.onSpawn(child)
      } else {
        child.emit('exit', 0)
      }
    })
    return child
  })
  return runClaudeCommandProcess(
    ['auth', 'login'],
    { windowsPath: options.configPath ?? 'C:\\config', linuxPath: null, wslDistro: null },
    60_000,
    { resolveBaseEnvironment: options.resolveBaseEnvironment }
  )
}

describe('runClaudeCommandProcess Windows interactive login', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.restoreAllMocks()
    roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
  })

  it.each([
    ['env: ‘claude’: No such file or directory', 127, 'cli_missing'],
    ['env: ‘node’: No such file or directory', 127, 'unknown'],
    ["Couldn't log in: proxy refused the connection", 1, 'network'],
    ['Proxy connection ended before receiving CONNECT response', 1, 'network']
  ])(
    'distinguishes missing commands from proxy failures during WSL login for %s',
    async (diagnostic, code, reason) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter()
      })
      spawnProcess.mockImplementationOnce(() => {
        queueMicrotask(() => {
          child.stderr.emit('data', Buffer.from(diagnostic))
          child.emit('close', code)
        })
        return child
      })
      const failure = await runClaudeCommandProcess(
        ['auth', 'login'],
        { windowsPath: createTempDir(), linuxPath: '/home/test', wslDistro: 'Ubuntu' },
        60000
      ).catch((error: unknown) => error)
      expect(signInReason(failure)).toBe(reason)
    }
  )

  it('distinguishes launch failures from a real exit 1 with the same user message', async () => {
    for (const [relayExitCode, reason] of [
      ['cli_missing', 'cli_missing'],
      ['cli_unrunnable', 'cli_unrunnable'],
      [1, 'process_exit']
    ] as const) {
      const failure = await runWindowsLogin('claude', {
        relayExitCode,
        configPath: createTempDir()
      }).catch((error: unknown) => error)
      expect(failure).toMatchObject({ message: CLAUDE_CLI_NOT_FOUND_MESSAGE })
      expect(signInReason(failure)).toBe(reason)
    }
  })

  it('opens no console when no Claude is found', async () => {
    noteLaunchReleasesRecorded()
    const home = createTempDir()
    vi.stubEnv('PATH', home)
    spawnProcess.mockClear()
    const failure = await runWindowsLogin('claude', {
      configPath: createTempDir(),
      resolveBaseEnvironment: async () => ({ HOME: home, USERPROFILE: home, PATH: home })
    }).catch((error: unknown) => error)
    vi.unstubAllEnvs()
    const starts = spawnProcess.mock.calls.length
    // Drops the console the helper queued, which nothing took.
    spawnProcess.mockReset()
    expect(failure).toMatchObject({ message: CLAUDE_CLI_NOT_FOUND_MESSAGE })
    expect(starts).toBe(0)
  })

  it('replaces every Windows proxy alias with one shell value', async () => {
    vi.stubEnv('HTTPS_PROXY', 'http://old.test')
    try {
      await runWindowsLogin('C:\\Tools\\claude.exe', {
        relayExitCode: 0,
        resolveBaseEnvironment: async () => ({ Https_Proxy: 'http://profile.test' })
      })
      const env = spawnProcess.mock.lastCall![0].env
      expect(Object.keys(env).filter((key) => key.toUpperCase() === 'HTTPS_PROXY')).toEqual([
        'HTTPS_PROXY'
      ])
      expect(env.HTTPS_PROXY).toBe('http://profile.test')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('rejects reauthentication when the console closes without changing auth state or credentials', async () => {
    const configDir = createTempDir()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stateFile = join(configDir, '.claude.json')
    writeFileSync(stateFile, '{"oauthAccount":{"emailAddress":"a@e.test"},"numStartups":1}')
    await expect(
      runWindowsLogin('C:\\Tools\\claude.exe', {
        configPath: configDir,
        relayExitCode: null,
        onSpawn: (child) => {
          writeFileSync(stateFile, '{"oauthAccount":{"emailAddress":"a@e.test"},"numStartups":2}')
          child.emit('exit', 0)
        }
      })
    ).rejects.toThrow(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)
    expect(warn).toHaveBeenCalledWith(
      '[claude-accounts] Claude sign-in ended without valid credentials:',
      'unchanged-credentials'
    )
  })

  it.skipIf(process.platform === 'win32')(
    'does not reject or poison the login cache when .claude.json is transiently unreadable',
    async () => {
      const configDir = createTempDir()
      const stateFile = join(configDir, '.claude.json')
      try {
        await expect(
          runWindowsLogin('C:\\Tools\\claude.exe', {
            configPath: configDir,
            relayExitCode: null,
            onSpawn: (child) => {
              writeFileSync(stateFile, '{"oauthAccount":{"emailAddress":"locked@example.test"}}')
              chmodSync(stateFile, 0o000)
              child.emit('exit', 0)
            }
          })
        ).resolves.toBe('')
        chmodSync(stateFile, 0o600)
        expect((await readClaudeFolderLoginAsync(stateFile))?.email).toBe('locked@example.test')
      } finally {
        if (existsSync(stateFile)) {
          chmodSync(stateFile, 0o600)
        }
      }
    }
  )
})

describe('runClaudeCommandProcess macOS and Linux start failure', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
  })

  it('says the CLI was not found when bare claude cannot be spawned', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    resolveClaudeCommand.mockReturnValue('claude')
    spawnProcess.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter()
      })
      const error = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' })
      queueMicrotask(() => child.emit('error', error))
      return child
    })

    await expect(
      runClaudeCommandProcess(
        ['auth', 'login', '--claudeai'],
        { windowsPath: '/config', linuxPath: null, wslDistro: null },
        60_000
      )
    ).rejects.toThrow(CLAUDE_CLI_NOT_FOUND_MESSAGE)
  })
})

describe('Claude host sign-in network', () => {
  const folder = { windowsPath: '/config', linuxPath: null, wslDistro: null }
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
    spawnProcess.mockReset()
  })

  it.each([undefined, 'http://settings.test:9000'])(
    'uses only shell network values with proxy setting %s',
    async (httpProxyUrl) => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
      vi.stubEnv('HTTPS_PROXY', 'http://stale.test')
      vi.stubEnv('CLAUDE_CODE_OAUTH_REFRESH_TOKEN', undefined)
      resolveClaudeCommand.mockReturnValue('/bin/claude')
      spawnProcess.mockImplementationOnce(() => {
        const child = Object.assign(new EventEmitter(), {
          stdout: new EventEmitter(),
          stderr: new EventEmitter()
        })
        queueMicrotask(() => child.emit('close', 0))
        return child
      })
      await runClaudeCommandProcess(['auth', 'login'], folder, 60000, {
        resolveBaseEnvironment: async () => ({
          https_proxy: 'http://shell.test',
          no_proxy: 'private.test',
          NODE_EXTRA_CA_CERTS: '/ca',
          SSL_CERT_FILE: '/cert',
          SSL_CERT_DIR: '/certs',
          CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'profile-token'
        }),
        networkProxySettings: { httpProxyUrl }
      })
      const env = spawnProcess.mock.lastCall![0].env
      expect(env).toMatchObject({
        https_proxy: httpProxyUrl ?? 'http://shell.test',
        no_proxy: httpProxyUrl ? '' : 'private.test',
        NODE_EXTRA_CA_CERTS: '/ca',
        SSL_CERT_FILE: '/cert',
        SSL_CERT_DIR: '/certs'
      })
      expect(env.HTTPS_PROXY).toBe(httpProxyUrl)
      expect(env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN).toBeUndefined()
    }
  )

  it
    .skipIf(process.platform === 'win32')
    .each(['claude', '/proc/orca-agent-cli-installed-only-on-windows/claude'])(
    'launches a new shell PATH install with a separate runtime and refreshed proxy after missing %s',
    async (missing) => {
      const home = mkdtempSync(join(tmpdir(), 'account cli '))
      try {
        noteLaunchReleasesRecorded()
        vi.stubEnv('PATH', home)
        const bin = join(home, 'new bin')
        const runtime = join(home, 'new runtime')
        mkdirSync(bin)
        mkdirSync(runtime)
        writeFileSync(join(bin, 'claude'), '#!/usr/bin/env probe-node\n', { mode: 0o755 })
        writeFileSync(
          join(runtime, 'probe-node'),
          '#!/bin/sh\nprintf "%s %s %s %s" "$2" "$3" "$HTTPS_PROXY" "$SSL_CERT_FILE"\n',
          {
            mode: 0o755
          }
        )
        resolveClaudeCommand.mockReturnValue(missing)
        spawnProcess.mockImplementationOnce(host.spawnProcess)
        const result = await runClaudeCommandProcess(['auth', 'login'], folder, 60000, {
          resolveBaseEnvironment: vi
            .fn()
            .mockRejectedValueOnce(new Error('Shell unavailable'))
            .mockResolvedValue({
              HOME: home,
              PATH: `${bin}:${runtime}`,
              HTTPS_PROXY: 'http://corp:1',
              SSL_CERT_FILE: '/corp.pem'
            })
        })
        expect(result).toBe('auth login http://corp:1 /corp.pem')
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32').each(['relative', 'through a symlink'])(
    'still starts a Claude only a PATH entry %s finds',
    async (entry) => {
      noteLaunchReleasesRecorded()
      const home = mkdtempSync(join(tmpdir(), 'relative-claude-'))
      mkdirSync(join(home, 'elsewhere', 'deep'), { recursive: true })
      mkdirSync(join(home, 'elsewhere', 'bin'))
      symlinkSync(join(home, 'elsewhere', 'deep'), join(home, 'alias'))
      const bin = join(home, 'elsewhere', 'bin')
      const folder = entry === 'relative' ? relative(process.cwd(), bin) : `${home}/alias/../bin`
      try {
        writeFileSync(join(bin, 'claude'), '#!/bin/sh\nprintf started\n', { mode: 0o755 })
        vi.stubEnv('PATH', `${folder}:/usr/bin:/bin`)
        resolveClaudeCommand.mockReturnValue('claude')
        spawnProcess.mockImplementationOnce(host.spawnProcess)
        const login = runClaudeCommandProcess(
          ['auth', 'login'],
          { windowsPath: home, linuxPath: null, wslDistro: null },
          60000,
          { resolveBaseEnvironment: async () => ({ HOME: home, PATH: '/usr/bin:/bin' }) }
        )
        await expect(login).resolves.toBe('started')
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }
  )

  it('cancels a pending shell read without starting Claude', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const controller = new AbortController()
    spawnProcess.mockClear()
    const login = runClaudeCommandProcess(['auth', 'login'], folder, 60000, {
      signal: controller.signal,
      resolveBaseEnvironment: () => new Promise(() => {})
    })
    controller.abort()
    await expect(login).rejects.toThrow(/cancelled/)
    expect(spawnProcess).not.toHaveBeenCalled()
  })
})
