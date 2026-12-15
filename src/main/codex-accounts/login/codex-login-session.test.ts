import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  CODEX_LOGIN_CANCELLED_MESSAGE,
  CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '../../../shared/agent-accounts/codex/codex-auth-errors'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { CodexAccountIdentity } from '../credentials/codex-account-identity'
import { CodexAccountRegistration } from '../account-management/codex-account-registration'
import { CodexAccountSelection } from '../account-management/codex-account-selection'
import { CodexConfigMirror } from '../managed-homes/codex-config-mirror'
import { CodexManagedHomeLifecycle } from '../managed-homes/codex-managed-home-lifecycle'
import { CodexManagedHomePath } from '../managed-homes/codex-managed-home-path'
import type { CodexRuntimeHomeService } from '../runtime-home-service'

const { resolveCodexCommandAsync, readExitCode } = vi.hoisted(() => ({
  resolveCodexCommandAsync: vi.fn<() => Promise<string>>(),
  readExitCode: vi.fn<() => Promise<number | null>>()
}))

vi.mock('../../codex-cli/command', () => ({ resolveCodexCommandAsync }))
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

import { runCodexLoginSession, type CodexLoginChild } from './codex-login-session'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const roots: string[] = []

function createTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codex-login-session-'))
  roots.push(dir)
  return dir
}

function createValidCodexAuth(email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(
    JSON.stringify({
      email,
      'https://api.openai.com/auth': {
        chatgpt_account_id: 'acct-1',
        workspace_account_id: 'acct-1'
      }
    })
  ).toString('base64url')
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'access-1',
      id_token: `${header}.${payload}.`,
      refresh_token: 'refresh-1',
      account_id: 'acct-1'
    }
  })
}

function createFakeChild(): CodexLoginChild & EventEmitter {
  return Object.assign(new EventEmitter(), {
    stdout: null,
    stderr: null,
    pid: 4242,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(() => true)
  })
}

function runWindowsCodexLogin(
  managedHomePath: string,
  options: {
    relayExitCode: number | null
    closeCode?: number | null
    onSpawn?: (child: CodexLoginChild & EventEmitter, homePath: string) => void
  }
): { promise: Promise<void>; cancel: () => boolean } {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  resolveCodexCommandAsync.mockResolvedValue('C:\\Tools\\codex.exe')
  readExitCode.mockResolvedValue(options.relayExitCode)
  let cancelFn: (() => boolean) | null = null
  const promise = runCodexLoginSession(managedHomePath, {
    wslCommand: 'wsl.exe',
    spawn: () => {
      const child = createFakeChild()
      queueMicrotask(() => {
        if (options.onSpawn) {
          options.onSpawn(child, managedHomePath)
        } else {
          child.emit('close', options.closeCode ?? 0)
        }
      })
      return child
    },
    killProcessTree: vi.fn(),
    setCancel: (cancel) => {
      cancelFn = cancel
    },
    onAuthUrl: vi.fn()
  })
  return { promise, cancel: () => cancelFn?.() ?? false }
}

describe('runCodexLoginSession Windows interactive login', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform)
    vi.restoreAllMocks()
    roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
  })

  it('rejects with the closed-early message and logs raw ENOENT when the console closes without credentials', async () => {
    const home = createTempHome()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { promise } = runWindowsCodexLogin(home, { relayExitCode: null, closeCode: 0 })

    await expect(promise).rejects.toThrow(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE)
    expect(warn).toHaveBeenCalledWith(
      '[codex-accounts] Codex sign-in ended without valid credentials:',
      expect.objectContaining({ code: 'ENOENT' })
    )
  })

  it('succeeds when the console closes after valid credentials were written', async () => {
    const home = createTempHome()

    const { promise } = runWindowsCodexLogin(home, {
      relayExitCode: null,
      onSpawn: (child, homePath) => {
        writeFileSync(join(homePath, 'auth.json'), createValidCodexAuth('alice@example.test'))
        child.emit('close', 0)
      }
    })

    await expect(promise).resolves.toBeUndefined()
  })

  it('keeps a real non-zero exit as an error', async () => {
    const home = createTempHome()

    const { promise } = runWindowsCodexLogin(home, { relayExitCode: 1, closeCode: 0 })

    await expect(promise).rejects.toThrow('Codex login exited with code 1.')
  })

  it('clears the login timeout once the process closes so async verification cannot time out', async () => {
    vi.useFakeTimers()
    try {
      const home = createTempHome()
      const deferredExitCode = Promise.withResolvers<number | null>()
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      resolveCodexCommandAsync.mockResolvedValue('C:\\Tools\\codex.exe')
      readExitCode.mockReturnValueOnce(deferredExitCode.promise)
      const child = createFakeChild()
      const promise = runCodexLoginSession(home, {
        wslCommand: 'wsl.exe',
        spawn: () => child,
        killProcessTree: vi.fn(),
        setCancel: vi.fn(),
        onAuthUrl: vi.fn()
      })
      await Promise.resolve()
      writeFileSync(join(home, 'auth.json'), createValidCodexAuth('late@example.test'))
      child.emit('close', 0)
      await vi.advanceTimersByTimeAsync(200_000)
      deferredExitCode.resolve(null)
      await expect(promise).resolves.toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves explicit cancellation', async () => {
    const home = createTempHome()
    const { promise, cancel } = runWindowsCodexLogin(home, {
      relayExitCode: null,
      onSpawn: () => {
        cancel()
      }
    })

    await expect(promise).rejects.toThrow(CODEX_LOGIN_CANCELLED_MESSAGE)
  })

  it('saves no account when closed early and succeeds when retried', async () => {
    const userDataDir = createTempHome()
    mkdirSync(join(userDataDir, 'codex-accounts'), { recursive: true })
    installFakeAppEnvironment({ getPath: () => userDataDir })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let settings: GlobalSettings = getDefaultSettings('/tmp')
    const storeDouble = {
      getSettings: () => settings,
      updateSettings: (patch: Partial<GlobalSettings>) => {
        settings = { ...settings, ...patch }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration and selection call only getSettings/updateSettings on Store.
    const store = storeDouble as unknown as Store
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration calls only refreshForCodexAccountChange on RateLimitService.
    const rateLimits = {
      refreshForCodexAccountChange: vi.fn().mockResolvedValue(undefined)
    } as unknown as RateLimitService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration calls only clearLastWrittenAuthJson and syncForCurrentSelection on CodexRuntimeHomeService.
    const runtimeHome = {
      clearLastWrittenAuthJson: vi.fn(),
      syncForCurrentSelection: vi.fn()
    } as unknown as CodexRuntimeHomeService
    const managedHomePaths = new CodexManagedHomePath()
    const managedHomes = new CodexManagedHomeLifecycle(managedHomePaths)
    const identity = new CodexAccountIdentity((path, accountId) =>
      managedHomePaths.assert(path, accountId)
    )
    const configMirror = new CodexConfigMirror(store, (path, accountId) =>
      managedHomePaths.assert(path, accountId)
    )
    vi.spyOn(configMirror, 'readForManagedHome').mockResolvedValue(null)
    vi.spyOn(configMirror, 'safeSyncIntoManagedHome').mockResolvedValue(undefined)
    vi.spyOn(configMirror, 'safeSyncToManagedHomes').mockResolvedValue(undefined)
    const selection = new CodexAccountSelection({
      store,
      rateLimits,
      runtimeHome,
      configMirror,
      lifecycle: {},
      resolveSystemDefault: async () => ({
        hasAuth: false,
        authKind: 'none',
        email: null,
        providerAccountId: null,
        workspaceLabel: null
      }),
      readIdentityFromHostHome: (path, accountId, validate) =>
        identity.readFromTrustedHome(
          managedHomePaths.assertHostOwnership(path, accountId),
          validate
        ),
      removeManagedHome: managedHomes.safeRemove.bind(managedHomes),
      discardResetAttempts: vi.fn()
    })
    const registration = new CodexAccountRegistration({
      store,
      rateLimits,
      runtimeHome,
      readIdentityFromHome: identity.readFromHome.bind(identity),
      selection,
      configMirror,
      managedHomePaths,
      managedHomes,
      login: () => Promise.resolve()
    })

    await expect(
      registration.add(
        undefined,
        (homePath) => runWindowsCodexLogin(homePath, { relayExitCode: null }).promise
      )
    ).rejects.toThrow(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE)

    expect(settings.codexManagedAccounts).toEqual([])
    expect(readdirSync(join(userDataDir, 'codex-accounts'))).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      '[codex-accounts] Codex sign-in ended without valid credentials:',
      expect.objectContaining({ code: 'ENOENT' })
    )

    // Trying again succeeds once the login writes valid credentials.
    const next = await registration.add(
      undefined,
      (homePath) =>
        runWindowsCodexLogin(homePath, {
          relayExitCode: null,
          onSpawn: (child, path) => {
            writeFileSync(join(path, 'auth.json'), createValidCodexAuth('retry@example.test'))
            child.emit('close', 0)
          }
        }).promise
    )

    expect(next.accounts).toHaveLength(1)
    expect(next.accounts[0]?.email).toBe('retry@example.test')
    expect(existsSync(join(settings.codexManagedAccounts[0]!.managedHomePath, 'auth.json'))).toBe(
      true
    )
  })
})
