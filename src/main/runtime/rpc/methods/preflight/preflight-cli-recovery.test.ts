import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { quotePosixShell } from '../../../../../shared/shell/launch/shell-argument-quoting'
import {
  clearGhRateLimitBlock,
  recordGhPrimaryRateLimit
} from '../../../../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import { resolveSelectedLocalCommand } from '../../../../ipc/command-path/command-path-resolver'
import * as preflightCommands from '../../../../ipc/preflight/preflight-command-exec'
import * as keychain from '../../../../macos-keychain/lock-state'
import { _resetPreflightCache, runPreflightCheck } from '../../../../preflight/agent-detection'
import {
  _resetHydrateShellPathCache,
  hydrateShellPath,
  type HydrationResult
} from '../../../../startup/shell-environment/hydrate-shell-path'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { PREFLIGHT_METHODS } from './preflight'

vi.mock('../../../../../shared/shell/command-resolution/system-cli-install-dirs', () => ({
  getSystemCliInstallDirectories: () => []
}))
vi.mock('../../../../pty/environment/windows-environment-path', () => ({
  mergePersistedWindowsPath: vi.fn(),
  mergePersistedWindowsPathAsync: vi.fn(async () => undefined)
}))
vi.mock('../../../../bitbucket/client', () => ({ getBitbucketAuthStatus: async () => undefined }))
vi.mock('../../../../azure-devops/client', () => ({
  getAzureDevOpsAuthStatus: async () => undefined
}))
vi.mock('../../../../gitea/client', () => ({ getGiteaAuthStatus: async () => undefined }))

afterEach(() => {
  _resetPreflightCache()
  _resetHydrateShellPathCache()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function useFixtureShell(binPath: string): Promise<void> {
  const shell = join(binPath, 'fixture-shell')
  await writeFile(
    shell,
    '#!/bin/sh\nexport PATH="${0%/*}"\nif [ -f "$0.profile" ]; then . "$0.profile"; fi\nexec /bin/sh -c "$2"\n',
    { mode: 0o700 }
  )
  vi.stubEnv('SHELL', shell)
}

async function writeCli(path: string, name: string, signedIn: boolean): Promise<void> {
  const authExitCode = signedIn ? 0 : 1
  if (process.platform === 'win32') {
    await writeFile(
      join(path, `${name}.cmd`),
      `@echo off\r\nif "%~1"=="--version" exit /b 0\r\nexit /b ${authExitCode}\r\n`
    )
    return
  }
  await writeFile(
    join(path, name),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then exit 0; fi\nexit ${authExitCode}\n`,
    { mode: 0o700 }
  )
}

it('recovers a missing gh and signed-out glab on a later check on the same server', async () => {
  const binPath = await mkdtemp(join(tmpdir(), 'orca-preflight-cli-'))
  onTestFinished(() => rm(binPath, { recursive: true, force: true }))
  vi.stubEnv('PATH', binPath)
  if (process.platform !== 'win32') {
    await useFixtureShell(binPath)
  }
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(0)
  await Promise.all([writeCli(binPath, 'git', true), writeCli(binPath, 'glab', false)])

  const dispatcher = new RpcDispatcher({
    runtime: new OrcaRuntimeService(),
    methods: PREFLIGHT_METHODS
  })
  const check = () =>
    dispatcher.dispatch({ id: 'check', authToken: 'test', method: 'preflight.check' })
  const unavailable = {
    gh: { installed: false, authenticated: false },
    glab: { installed: true, authenticated: false }
  }
  await expect(check()).resolves.toMatchObject({ ok: true, result: unavailable })

  let ghPath = binPath
  if (process.platform !== 'win32') {
    ghPath = join(binPath, 'new-bin')
    await mkdir(ghPath)
    await writeFile(
      join(binPath, 'fixture-shell.profile'),
      `export PATH=${quotePosixShell(ghPath)}:"$PATH"\n`
    )
  }
  await Promise.all([writeCli(ghPath, 'gh', true), writeCli(binPath, 'glab', true)])
  vi.setSystemTime(29_999)
  await expect(check()).resolves.toMatchObject({ ok: true, result: unavailable })

  vi.setSystemTime(30_000)
  await expect(check()).resolves.toMatchObject({
    ok: true,
    result: {
      gh: { installed: true, authenticated: true },
      glab: { installed: true, authenticated: true }
    }
  })
})

it.skipIf(process.platform === 'win32')(
  'rechecks a carried-forward GitHub login after Keychain unlock and rate-limit recovery',
  async () => {
    const binPath = await mkdtemp(join(tmpdir(), 'orca-preflight-locked-'))
    onTestFinished(() => rm(binPath, { recursive: true, force: true }))
    vi.stubEnv('PATH', binPath)
    vi.stubEnv('GH_HOST', 'github.com')
    vi.stubEnv('GH_TOKEN', undefined)
    vi.stubEnv('GITHUB_TOKEN', undefined)
    vi.stubEnv('GH_ENTERPRISE_TOKEN', undefined)
    vi.stubEnv('GITHUB_ENTERPRISE_TOKEN', undefined)
    await useFixtureShell(binPath)
    await Promise.all(['git', 'gh', 'glab'].map((name) => writeCli(binPath, name, true)))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const ready = { gh: { authenticated: true }, glab: { authenticated: true } }
    await expect(runPreflightCheck()).resolves.toMatchObject(ready)

    await writeCli(binPath, 'gh', false)
    const exec = preflightCommands.execLocalPreflightCommandOrThrow
    const status = vi.spyOn(preflightCommands, 'execLocalPreflightCommandOrThrow')
    const lock = vi.spyOn(keychain, 'readMacOSKeychainLock').mockResolvedValue('locked')
    onTestFinished(() => {
      lock.mockRestore()
    })
    onTestFinished(() => clearGhRateLimitBlock('core'))
    try {
      status.mockImplementation((binary, args, options) =>
        binary === join(binPath, 'gh') && args[1] === 'status'
          ? Promise.reject(Object.assign(new Error('timeout'), { timedOut: true }))
          : exec(binary, args, options)
      )
      await expect(runPreflightCheck(true)).resolves.toMatchObject({
        gh: { authenticated: true, authUnconfirmed: true },
        glab: { authenticated: true }
      })
      status.mockImplementation(exec)
      // Another GitHub request can trip the breaker while the Keychain is still locked.
      recordGhPrimaryRateLimit('core', 10_000)
      await expect(runPreflightCheck(true)).resolves.toMatchObject({
        gh: { authenticated: true, authUnconfirmed: true, authRetryAt: 10_000 }
      })
      vi.setSystemTime(10_000)
      const retry = await runPreflightCheck(true)
      expect(retry.gh.authRetryAt).toBeUndefined()
      expect(retry).toMatchObject({
        gh: { authenticated: true, authUnconfirmed: true }
      })
    } finally {
      status.mockRestore()
    }
    lock.mockResolvedValue('unlocked')
    // The first unlocked retry trips the breaker. The next retry sees the hold.
    await writeFile(
      join(binPath, 'gh'),
      '#!/bin/sh\nif [ "$1" = "--version" ]; then exit 0; fi\necho "API rate limit exceeded" >&2\nexit 1\n'
    )
    vi.setSystemTime(40_000)
    const limited = await runPreflightCheck()
    expect(limited.gh).toMatchObject({ authenticated: true, authUnconfirmed: true })
    expect(limited.gh.authRetryAt).toBeGreaterThan(Date.now())
    await writeCli(binPath, 'gh', false)
    vi.setSystemTime(70_000)
    await expect(runPreflightCheck()).resolves.toMatchObject(ready)
    vi.setSystemTime(360_000)
    await expect(runPreflightCheck()).resolves.toMatchObject({
      gh: { authenticated: false },
      glab: { authenticated: true }
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'allows a gh launcher to supply a token when the parent has none and Keychain is locked',
  async () => {
    const binPath = await mkdtemp(join(tmpdir(), 'orca-preflight-launcher-'))
    onTestFinished(() => rm(binPath, { recursive: true, force: true }))
    vi.stubEnv('PATH', binPath)
    for (const name of [
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'GH_ENTERPRISE_TOKEN',
      'GITHUB_ENTERPRISE_TOKEN'
    ]) {
      vi.stubEnv(name, undefined)
    }
    await useFixtureShell(binPath)
    await writeFile(
      join(binPath, 'gh'),
      `#!/bin/sh
if [ "$1" = "--version" ]; then exit 0; fi
export GH_TOKEN=launcher-token
if [ "$2" = "token" ]; then echo "$GH_TOKEN"; else exit 1; fi
`,
      { mode: 0o700 }
    )
    const exec = preflightCommands.execLocalPreflightCommandOrThrow
    const status = vi.spyOn(preflightCommands, 'execLocalPreflightCommandOrThrow')
    const lock = vi.spyOn(keychain, 'readMacOSKeychainLock').mockResolvedValue('locked')
    try {
      status.mockImplementation((binary, args, options) =>
        binary === join(binPath, 'gh') && args[1] === 'status'
          ? Promise.reject(Object.assign(new Error('timeout'), { timedOut: true }))
          : exec(binary, args, options)
      )
      await expect(runPreflightCheck()).resolves.toMatchObject({
        gh: { authenticated: true }
      })
    } finally {
      status.mockRestore()
      lock.mockRestore()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'joins an ongoing shell refresh and revalidates the ready CLI against the new PATH',
  async () => {
    const binPath = await mkdtemp(join(tmpdir(), 'orca-preflight-cli-'))
    onTestFinished(() => rm(binPath, { recursive: true, force: true }))
    const healthyBin = join(binPath, 'healthy-bin')
    const newBin = join(binPath, 'new-bin')
    await Promise.all([mkdir(healthyBin), mkdir(newBin)])
    vi.stubEnv('PATH', binPath)
    await useFixtureShell(binPath)
    await Promise.all([
      writeFile(
        join(binPath, 'fixture-shell.profile'),
        `export PATH="$PATH":${quotePosixShell(healthyBin)}\n`
      ),
      writeFile(join(binPath, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o700 }),
      writeCli(binPath, 'git', true),
      writeCli(healthyBin, 'gh', true)
    ])
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const ready = { installed: true, authenticated: true }
    await expect(runPreflightCheck()).resolves.toMatchObject({
      gh: ready,
      glab: { installed: false, authenticated: false }
    })
    await expect(resolveSelectedLocalCommand('gh')).resolves.toBe(join(healthyBin, 'gh'))

    await writeCli(newBin, 'glab', true)
    vi.setSystemTime(30_000)
    const shellResult = Promise.withResolvers<HydrationResult>()
    const refresh = hydrateShellPath({ force: true, spawner: () => shellResult.promise })
    const retry = runPreflightCheck()
    shellResult.resolve({
      ok: true,
      failureReason: 'none',
      segments: [newBin, binPath, healthyBin]
    })
    await refresh
    await expect(retry).resolves.toMatchObject({ gh: ready, glab: ready })
    await expect(resolveSelectedLocalCommand('gh')).resolves.toBe(join(healthyBin, 'gh'))
  }
)

it.skipIf(process.platform === 'win32')(
  'answers within the remote budget when gh auth and the glab version probe hang',
  async () => {
    const binPath = await mkdtemp(join(tmpdir(), 'orca-preflight-timeout-'))
    const pids = async () =>
      Promise.all(
        (await readdir(binPath))
          .filter((name) => name.endsWith('.pid'))
          .map(async (name) => Number(await readFile(join(binPath, name), 'utf8')))
      )
    onTestFinished(async () => {
      for (const pid of await pids()) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
            throw error
          }
        }
      }
      await rm(binPath, { recursive: true, force: true })
    })
    vi.stubEnv('PATH', binPath)
    await useFixtureShell(binPath)
    await writeCli(binPath, 'git', true)
    // gh: both `auth status` and the local `auth token` fallback hang; glab: --version hangs.
    await Promise.all(
      (['gh', 'glab'] as const).map((command) =>
        writeFile(
          join(binPath, command),
          [
            '#!/bin/sh',
            `if [ "$1" != "${command === 'gh' ? 'auth' : '--version'}" ]; then exit 0; fi`,
            "trap '' TERM",
            'if [ "$1" = auth ]; then printf "Logged in\\n"; fi',
            'printf "%s\\n" "$$" > "$0.$1$2.pid"',
            'exec /bin/sleep 60'
          ].join('\n'),
          { mode: 0o700 }
        )
      )
    )
    const dispatcher = new RpcDispatcher({
      runtime: new OrcaRuntimeService(),
      methods: PREFLIGHT_METHODS
    })

    const startedAt = Date.now()
    await expect(
      dispatcher.dispatch({ id: 'check', authToken: 'test', method: 'preflight.check' })
    ).resolves.toMatchObject({
      ok: true,
      result: {
        gh: { installed: true, authenticated: false },
        glab: { installed: false, authenticated: false }
      }
    })
    // Renderer preflight.check calls to a remote runtime give up after 15s.
    expect(Date.now() - startedAt).toBeLessThan(15_000)
    const hung = await pids()
    expect(hung).toHaveLength(3)
    for (const pid of hung) {
      expect(() => process.kill(pid, 0)).toThrow('ESRCH')
    }
  },
  20_000
)
