import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ManagedDataAccountService } from '../managed-data-accounts/service'
import { sharedDevinSessionsDir } from '../managed-data-accounts/opencode-shared-store'
import { managedAccountLaunchEnvironment } from '../managed-data-accounts/launch-environment'
import { createManagedDataSwitchAdapter } from '../managed-data-accounts/automatic-managed-data-account-switch'
import { devinAcpAccountBinding } from './devin-acp-account-binding'
import {
  captureManagedDataAccountOriginalEnvironment,
  restoreManagedDataAccountEnvironment
} from '../../shared/agent-launch/environment/managed-data-account-environment'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID,
  managedDataAccountResumeEnv
} from '../../shared/agent-launch/environment/managed-data-account-resume'
import type { AutomaticAccountSwitchCut } from '../providers/accounts/automatic-switch-adapter'
import type { AccountSwitchSettings } from '../providers/accounts/automatic-switch-reason'

const tempDirs: string[] = []
const makeTempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function seedDevinLogin(sourceDataHome: string, token: string): void {
  const dir = join(sourceDataHome, 'devin')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'credentials.toml'), `windsurf_api_key = "${token}"\n`)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Devin shared sessions folder and ACP continuation', () => {
  it('routes new Devin chats to shared DEVIN_SESSIONS_DIR with per-account credentials on POSIX and Windows, preserves legacy homes and explicit overrides, and discovers shared history after removal', async () => {
    const root = join(makeTempDir('orca-devin-root-'), 'managed-data-accounts')
    mkdirSync(root, { recursive: true })
    const [srcA, srcB] = ['a', 'b'].map((n) => makeTempDir(`orca-devin-${n}-`))
    seedDevinLogin(srcA, 'tok-a')
    seedDevinLogin(srcB, 'tok-b')
    const service = new ManagedDataAccountService(root)
    const idA = (await service.add('devin', srcA, 'Devin A')).accounts[0]!.id
    const idB = (await service.add('devin', srcB, 'Devin B')).accounts[1]!.id
    await service.select('devin', idA)

    const sharedSessions = sharedDevinSessionsDir(root)
    mkdirSync(join(sharedSessions, 'cli'), { recursive: true })

    // POSIX binding resolves to shared sessions home and uses active account A's XDG_DATA_HOME.
    const posix = devinAcpAccountBinding(() => service, 'linux')
    const home = await posix.resolve({ launchEnv: {}, stateDirectory: root })
    expect(home).toEqual({ variable: 'XDG_DATA_HOME', path: sharedSessions })
    expect(posix.environment(home, {})).toEqual({
      XDG_DATA_HOME: join(root, 'devin', idA.toLowerCase(), 'data'),
      DEVIN_SESSIONS_DIR: sharedSessions
    })
    // Explicit DEVIN_SESSIONS_DIR override is preserved.
    expect(posix.environment(home, { DEVIN_SESSIONS_DIR: '/custom/devin' })).toEqual({
      XDG_DATA_HOME: join(root, 'devin', idA.toLowerCase(), 'data'),
      DEVIN_SESSIONS_DIR: '/custom/devin'
    })
    expect(
      await posix.prepare?.({
        XDG_DATA_HOME: join(root, 'devin', idA.toLowerCase(), 'data'),
        DEVIN_SESSIONS_DIR: '/custom/devin'
      })
    ).toEqual({
      key: idA,
      target: idA
    })

    // Switching active account to B before prepare still attributes key to A (the actual env credentials).
    await service.select('devin', idB)
    expect(
      await posix.prepare?.({ XDG_DATA_HOME: join(root, 'devin', idA.toLowerCase(), 'data') })
    ).toEqual({
      key: idA,
      target: idB
    })
    await service.select('devin', idA)

    // Windows binding scopes APPDATA to the active account while sharing DEVIN_SESSIONS_DIR.
    const win = devinAcpAccountBinding(() => service, 'win32')
    const winHome = await win.resolve({ launchEnv: {}, stateDirectory: root })
    expect(winHome).toEqual({ variable: 'APPDATA', path: sharedSessions })
    expect(win.environment(winHome, {})).toEqual({
      APPDATA: join(root, 'devin', idA.toLowerCase(), 'data'),
      DEVIN_SESSIONS_DIR: sharedSessions
    })

    // Switching active account to B reuses the same home with B's credentials.
    await service.select('devin', idB)
    expect(posix.environment(home, {})).toEqual({
      XDG_DATA_HOME: join(root, 'devin', idB.toLowerCase(), 'data'),
      DEVIN_SESSIONS_DIR: sharedSessions
    })

    // Old per-profile Devin home stays pinned and strips any inherited managed DEVIN_SESSIONS_DIR overlay.
    const legacyHome = {
      variable: 'XDG_DATA_HOME',
      path: join(root, 'devin', idA.toLowerCase(), 'data')
    }
    expect(
      posix.environment(legacyHome, {
        XDG_DATA_HOME: join(root, 'devin', idB.toLowerCase(), 'data'),
        DEVIN_SESSIONS_DIR: sharedSessions,
        ORCA_DATA_ACCOUNT_PROVIDER: 'devin',
        ORCA_DATA_ACCOUNT_DATA_HOME: join(root, 'devin', idB.toLowerCase(), 'data'),
        ORCA_DATA_ACCOUNT_DEVIN_SESSIONS_DIR: sharedSessions
      })
    ).toEqual({
      XDG_DATA_HOME: join(root, 'devin', idA.toLowerCase(), 'data')
    })

    // Shared resume locator recognizes shared cli/sessions.db before System fallback.
    expect(
      managedDataAccountResumeEnv({
        agent: 'devin',
        filePath: join(sharedSessions, 'cli', 'sessions.db')
      })
    ).toEqual({ [MANAGED_DATA_ACCOUNT_RESUME_ENV]: SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID })

    // With no active Devin account, resuming shared history refuses instead of creating a fresh System session.
    await service.select('devin', null)
    expect(() => posix.environment(home, {})).toThrow(/Select a saved Devin account/)
    expect(() =>
      managedAccountLaunchEnvironment(service, 'devin', SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID)
    ).toThrow(/Select a saved Devin account/)

    // Shared sessions directory stays discoverable even after all logins are removed.
    await service.remove('devin', idA)
    await service.remove('devin', idB)
    expect(service.transcriptEnvironments('devin')).toEqual([
      { DEVIN_SESSIONS_DIR: sharedSessions }
    ])
  })

  it('restores APPDATA and DEVIN_SESSIONS_DIR and accepts older baseline snapshots', () => {
    const base: Record<string, string> = {
      XDG_DATA_HOME: '/orig/data',
      XDG_STATE_HOME: '/orig/state',
      APPDATA: '/orig/appdata',
      DEVIN_SESSIONS_DIR: '/orig/sessions'
    }
    captureManagedDataAccountOriginalEnvironment(base)
    const env: Record<string, string | undefined> = { ...base }
    env.XDG_DATA_HOME = '/managed/devin/a/data'
    env.XDG_STATE_HOME = '/managed/devin/a/state'
    env.APPDATA = '/managed/devin/a/data'
    env.DEVIN_SESSIONS_DIR = '/managed/devin/sessions'
    env.ORCA_DATA_ACCOUNT_PROVIDER = 'devin'
    env.ORCA_DATA_ACCOUNT_DATA_HOME = '/managed/devin/a/data'
    env.ORCA_DATA_ACCOUNT_STATE_HOME = '/managed/devin/a/state'
    env.ORCA_DATA_ACCOUNT_DEVIN_SESSIONS_DIR = '/managed/devin/sessions'

    restoreManagedDataAccountEnvironment(env)
    expect(env.XDG_DATA_HOME).toBe('/orig/data')
    expect(env.APPDATA).toBe('/orig/appdata')
    expect(env.DEVIN_SESSIONS_DIR).toBe('/orig/sessions')
    expect(env.ORCA_DATA_ACCOUNT_DEVIN_SESSIONS_DIR).toBeUndefined()

    // Older baseline snapshot without APPDATA/DEVIN_SESSIONS_DIR still parses and strips owned overrides.
    const legacyEnv: Record<string, string | undefined> = {
      XDG_DATA_HOME: '/managed/devin/a/data',
      XDG_STATE_HOME: '/managed/devin/a/state',
      APPDATA: '/managed/devin/a/data',
      DEVIN_SESSIONS_DIR: '/managed/devin/sessions',
      ORCA_DATA_ACCOUNT_PROVIDER: 'devin',
      ORCA_DATA_ACCOUNT_DATA_HOME: '/managed/devin/a/data',
      ORCA_DATA_ACCOUNT_STATE_HOME: '/managed/devin/a/state',
      ORCA_DATA_ACCOUNT_DEVIN_SESSIONS_DIR: '/managed/devin/sessions',
      ORCA_DATA_ACCOUNT_ORIGINAL_ENV: JSON.stringify({
        XDG_DATA_HOME: null,
        XDG_STATE_HOME: null,
        OPENCODE_AUTH_CONTENT: null,
        OPENCODE_DB: null
      })
    }
    restoreManagedDataAccountEnvironment(legacyEnv)
    expect(legacyEnv.XDG_DATA_HOME).toBeUndefined()
    expect(legacyEnv.APPDATA).toBeUndefined()
    expect(legacyEnv.DEVIN_SESSIONS_DIR).toBeUndefined()
  })

  it('switches shared Devin chats to the next saved account while keeping legacy per-profile Devin chats on stays-on-profile', async () => {
    const root = join(makeTempDir('orca-devin-sw-root-'), 'managed-data-accounts')
    mkdirSync(root, { recursive: true })
    const [srcA, srcB] = ['a', 'b'].map((n) => makeTempDir(`orca-devin-sw-${n}-`))
    seedDevinLogin(srcA, 'tok-a')
    seedDevinLogin(srcB, 'tok-b')
    const service = new ManagedDataAccountService(root)
    const idA = (await service.add('devin', srcA, 'Devin A')).accounts[0]!.id
    const idB = (await service.add('devin', srcB, 'Devin B')).accounts[1]!.id
    await service.select('devin', idA)

    const NOW = 1_800_000_000_000
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal settings fixture for Devin switch test.
    const settings = {
      automaticAccountSwitching: true,
      nativeChatAutoContinueAfterUsageLimit: true
    } as unknown as AccountSwitchSettings
    const adapter = createManagedDataSwitchAdapter('devin', 'Devin', {
      settings: () => settings,
      saveState: () => undefined,
      service: () => service,
      stateKey: () => 'k',
      now: () => NOW
    })

    const sharedCut: AutomaticAccountSwitchCut = {
      id: 'chat-shared',
      home: { variable: 'XDG_DATA_HOME', path: sharedDevinSessionsDir(root) },
      launchedAccountId: idA,
      cut: { fence: 1, chain: 0, turnItemId: 't1', turnEndedAt: NOW - 1000, resetsAt: NOW + 60_000 }
    }
    const legacyCut: AutomaticAccountSwitchCut = {
      id: 'chat-legacy',
      home: { variable: 'XDG_DATA_HOME', path: join(root, 'devin', idA.toLowerCase(), 'data') },
      launchedAccountId: idA,
      cut: { fence: 1, chain: 0, turnItemId: 't2', turnEndedAt: NOW - 1000, resetsAt: NOW + 60_000 }
    }
    const res = await adapter.switch({
      provider: 'devin',
      hostId: 'local',
      cuts: [sharedCut, legacyCut],
      isCurrent: () => true,
      commitAtCut: async (_cut, run) => run()
    })

    expect(service.list('devin').activeAccountId).toBe(idB)
    expect(res && 'handled' in res ? res.handled?.map((c) => c.id) : undefined).toEqual([
      'chat-shared'
    ])
    expect(res && 'skippedReasons' in res ? res.skippedReasons : undefined).toEqual([
      { cut: legacyCut, reason: 'stays-on-profile', profiles: { from: 'Devin A', to: 'Devin B' } }
    ])
  })
})
