import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  clearGhRateLimitBlock,
  recordGhPrimaryRateLimit
} from '../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import { isGhAuthUnconfirmed } from '#shared/github/accounts/gh-preflight-auth'
import * as preflightCommands from './preflight-command-exec'
import * as keychain from '../macos-keychain/lock-state'
import { _resetPreflightCache, runPreflightCheck } from './agent-detection'
import { _resetHydrateShellPathCache } from '../shell-environment/hydrate-shell-path'

vi.mock('#shared/shell/command-resolution/system-cli-install-dirs', () => ({
  getSystemCliInstallDirectories: () => []
}))
vi.mock('../bitbucket/client', () => ({ getBitbucketAuthStatus: async () => undefined }))
vi.mock('../azure-devops/client', () => ({
  getAzureDevOpsAuthStatus: async () => undefined
}))
vi.mock('../gitea/client', () => ({ getGiteaAuthStatus: async () => undefined }))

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
  await writeFile(
    join(path, name),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then exit 0; fi\nexit ${authExitCode}\n`,
    { mode: 0o700 }
  )
}

it.skipIf(process.platform === 'win32')(
  'keeps locked retries but forgets stale logins across integration resets and rate limits',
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
      // Other providers can connect and disconnect before the user retries GitHub.
      _resetPreflightCache('integrations')
      _resetPreflightCache('integrations')
      await expect(runPreflightCheck(true)).resolves.toMatchObject({
        gh: { authenticated: false, authUnconfirmed: true }
      })
      // A failed version check during a CLI update cannot settle a locked login.
      await writeFile(join(binPath, 'gh'), '#!/bin/sh\nexit 1\n')
      await expect(runPreflightCheck(true)).resolves.toMatchObject({
        gh: { installed: false, authenticated: false }
      })
      await writeCli(binPath, 'gh', false)
      await expect(runPreflightCheck(true)).resolves.toMatchObject({
        gh: { installed: true, authenticated: false, authUnconfirmed: true }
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
    expect(limited.gh).toMatchObject({ authenticated: false, authUnconfirmed: true })
    expect(isGhAuthUnconfirmed(limited.gh)).toBe(true)
    expect(limited.gh.authRetryAt).toBeGreaterThan(Date.now())
    await writeCli(binPath, 'gh', false)
    vi.setSystemTime(70_000)
    await expect(runPreflightCheck()).resolves.toMatchObject({
      gh: { authenticated: false, authUnconfirmed: true },
      glab: { authenticated: true }
    })
    vi.setSystemTime(360_000)
    const recovered = await runPreflightCheck()
    expect(recovered.gh).not.toHaveProperty('authUnconfirmed')
    expect(isGhAuthUnconfirmed(recovered.gh)).toBe(false)
    expect(recovered).toMatchObject({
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
