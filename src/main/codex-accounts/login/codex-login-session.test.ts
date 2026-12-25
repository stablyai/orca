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
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const claims = {
    email,
    'https://api.openai.com/auth': { chatgpt_account_id: 'acct-1', workspace_account_id: 'acct-1' }
  }
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'access-1',
      id_token: `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`,
      refresh_token: 'refresh-1',
      account_id: 'acct-1'
    }
  })
}

const createFakeChild = (): CodexLoginChild & EventEmitter =>
  Object.assign(new EventEmitter(), {
    stdout: null,
    stderr: null,
    pid: 4242,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(() => true)
  })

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

it.each([
  ['keyring', false],
  ['file', true]
] as const)('requires auth.json after a %s login: %s', async (credentialStore, required) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
  resolveCodexCommandAsync.mockResolvedValue('codex')
  const home = createTempHome()
  const login = runCodexLoginSession(home, {
    credentialStore,
    wslCommand: 'wsl.exe',
    spawn: ({ args }) => {
      expect(args).toEqual(['-c', `cli_auth_credentials_store="${credentialStore}"`, 'login'])
      const child = createFakeChild()
      queueMicrotask(() => child.emit('close', 0))
      return child
    },
    killProcessTree: vi.fn(),
    setCancel: vi.fn(),
    onAuthUrl: vi.fn()
  })
  await (required
    ? expect(login).rejects.toThrow(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE)
    : expect(login).resolves.toBeUndefined())
  Object.defineProperty(process, 'platform', originalPlatform)
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

describe('runCodexLoginSession Windows interactive login', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform)
    vi.restoreAllMocks()
    roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
  })

  it('handles closed-early, valid-credentials, non-zero exit, and cancellation outcomes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      runWindowsCodexLogin(createTempHome(), { relayExitCode: null, closeCode: 0 }).promise
    ).rejects.toThrow(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE)
    expect(warn).toHaveBeenCalledWith(
      '[codex-accounts] Codex sign-in ended without valid credentials:',
      expect.objectContaining({ code: 'ENOENT' })
    )
    await expect(
      runWindowsCodexLogin(createTempHome(), {
        relayExitCode: null,
        onSpawn: (child, homePath) => {
          writeFileSync(join(homePath, 'auth.json'), createValidCodexAuth('alice@example.test'))
          child.emit('close', 0)
        }
      }).promise
    ).resolves.toBeUndefined()
    await expect(
      runWindowsCodexLogin(createTempHome(), { relayExitCode: 1, closeCode: 0 }).promise
    ).rejects.toThrow('Codex login exited with code 1.')
    const cancelled = runWindowsCodexLogin(createTempHome(), {
      relayExitCode: null,
      onSpawn: () => {
        cancelled.cancel()
      }
    })
    await expect(cancelled.promise).rejects.toThrow(CODEX_LOGIN_CANCELLED_MESSAGE)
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

  it('saves no account when closed early and succeeds when retried', async () => {
    const userDataDir = createTempHome()
    mkdirSync(join(userDataDir, 'codex-accounts'), { recursive: true })
    installFakeAppEnvironment({ getPath: () => userDataDir })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let settings: GlobalSettings = getDefaultSettings('/tmp')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration and selection call only getSettings/updateSettings on Store.
    const store = {
      getSettings: () => settings,
      updateSettings: (patch: Partial<GlobalSettings>) => {
        settings = { ...settings, ...patch }
      }
    } as unknown as Store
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
    const assertHome = managedHomePaths.assert.bind(managedHomePaths)
    const identity = new CodexAccountIdentity(assertHome)
    const configMirror = new CodexConfigMirror(store, assertHome)
    vi.spyOn(configMirror, 'seedForLogin').mockResolvedValue(null)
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
        (home) => runWindowsCodexLogin(home, { relayExitCode: null }).promise
      )
    ).rejects.toThrow(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE)
    expect(settings.codexManagedAccounts).toEqual([])
    expect(readdirSync(join(userDataDir, 'codex-accounts'))).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      '[codex-accounts] Codex sign-in ended without valid credentials:',
      expect.objectContaining({ code: 'ENOENT' })
    )

    const next = await registration.add(
      undefined,
      (home) =>
        runWindowsCodexLogin(home, {
          relayExitCode: null,
          onSpawn: (child, path) => {
            writeFileSync(join(path, 'auth.json'), createValidCodexAuth('retry@example.test'))
            child.emit('close', 0)
          }
        }).promise
    )
    expect(next.accounts.map((account) => account.email)).toEqual(['retry@example.test'])
    expect(existsSync(join(settings.codexManagedAccounts[0]!.managedHomePath, 'auth.json'))).toBe(
      true
    )
  })
})
