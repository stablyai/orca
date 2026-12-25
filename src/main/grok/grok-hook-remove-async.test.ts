import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { randomUUID } from 'node:crypto'
import {
  readGrokHookConfigSnapshot,
  removeGrokHookConfigIfUnchanged
} from './grok-hook-config-file'
import { grokHookService } from './hook-service'

const NUL_FILLED = Buffer.alloc(1_866)
const USER_HOOK_CONFIG = {
  hooks: {
    Notification: [{ hooks: [{ type: 'command', command: 'echo user-owned' }] }]
  }
}

let home = ''

setAppEnvironment({
  getPath: () => join(home, 'userData'),
  getAppPath: () => join(home, 'app'),
  getVersion: () => '0.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})

function installAndCreateBackup(initialConfig?: Record<string, unknown>): {
  configPath: string
  backupPath: string
  installedJson: string
} {
  const configPath = grokHookService.getStatus().configPath
  mkdirSync(dirname(configPath), { recursive: true })
  if (initialConfig !== undefined) {
    writeFileSync(configPath, `${JSON.stringify(initialConfig, null, 2)}\n`, 'utf8')
  }
  const installedStatus = grokHookService.install({ userInitiated: true })
  expect(installedStatus.state).toBe('installed')
  const installedJson = readFileSync(configPath, 'utf8')
  const backupPath = `${configPath}.bak`
  writeFileSync(backupPath, installedJson, 'utf8')
  return { configPath, backupPath, installedJson }
}

describe('grokHookService crash-NUL-filled removal recovery', () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-grok-remove-async-'))
    homedirMock.mockReturnValue(home)
    vi.stubEnv('GROK_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(home, 'userData'))
    vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'))
    vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('removeAsync deletes an Orca-only NUL-filled config and its .bak', async () => {
    const { configPath, backupPath } = installAndCreateBackup()
    writeFileSync(configPath, NUL_FILLED)

    const status = await grokHookService.removeAsync()

    expect(status).toMatchObject({
      agent: 'grok',
      state: 'not_installed',
      configPath,
      managedHooksPresent: false,
      detail: null
    })
    expect(existsSync(configPath)).toBe(false)
    expect(existsSync(backupPath)).toBe(false)
  })

  it('removeAsync still deletes a hookless .bak after removing Orca hooks from the live config', async () => {
    const { configPath, backupPath } = installAndCreateBackup()
    writeFileSync(backupPath, '{}\n', 'utf8')

    const status = await grokHookService.removeAsync()

    expect(status).toMatchObject({
      agent: 'grok',
      state: 'not_installed',
      configPath,
      managedHooksPresent: false,
      detail: null
    })
    expect(existsSync(configPath)).toBe(false)
    expect(existsSync(backupPath)).toBe(false)
  })

  it('removeAsync strips Orca entries and rebuilds preserved user hooks from .bak', async () => {
    const { configPath, backupPath } = installAndCreateBackup(USER_HOOK_CONFIG)
    writeFileSync(configPath, NUL_FILLED)

    const status = await grokHookService.removeAsync()

    expect(status).toMatchObject({
      agent: 'grok',
      state: 'not_installed',
      configPath,
      managedHooksPresent: false,
      detail: null
    })
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual(USER_HOOK_CONFIG)
    expect(JSON.parse(readFileSync(backupPath, 'utf8'))).toEqual(USER_HOOK_CONFIG)
  })

  it('removeAsync and remove rebuild a NUL-filled config from a user-only or opt-out .bak without deleting opt-out or .bak', async () => {
    const configPath = grokHookService.getStatus().configPath
    const backupPath = `${configPath}.bak`
    mkdirSync(dirname(configPath), { recursive: true })

    // User opt-out `{}` must be restored and its .bak preserved (never unlinked).
    writeFileSync(backupPath, '{}\n', 'utf8')
    writeFileSync(configPath, NUL_FILLED)

    const asyncStatus = await grokHookService.removeAsync()
    expect(asyncStatus).toMatchObject({ state: 'not_installed', detail: null })
    expect(existsSync(configPath)).toBe(true)
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({})
    expect(existsSync(backupPath)).toBe(true)
    expect(readFileSync(backupPath, 'utf8')).toBe('{}\n')

    // Hookless user settings in .bak must also be restored with .bak preserved by both removeAsync and remove.
    const hooklessUserConfig = '{\n  "userSetting": "kept"\n}\n'
    writeFileSync(backupPath, hooklessUserConfig, 'utf8')
    writeFileSync(configPath, NUL_FILLED)

    const hooklessAsyncStatus = await grokHookService.removeAsync()
    expect(hooklessAsyncStatus).toMatchObject({ state: 'not_installed', detail: null })
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({ userSetting: 'kept' })
    expect(existsSync(backupPath)).toBe(true)
    expect(readFileSync(backupPath, 'utf8')).toBe(hooklessUserConfig)

    // Sync remove also repairs a NUL-filled hookless user config and keeps .bak intact.
    writeFileSync(backupPath, hooklessUserConfig, 'utf8')
    writeFileSync(configPath, NUL_FILLED)

    const syncStatus = await grokHookService.remove()
    expect(syncStatus).toMatchObject({ state: 'not_installed', detail: null })
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({ userSetting: 'kept' })
    expect(existsSync(backupPath)).toBe(true)
    expect(readFileSync(backupPath, 'utf8')).toBe(hooklessUserConfig)
  })

  it('stays in parse error when NUL-filled config has no .bak or when file is empty/whitespace without NULs', async () => {
    const { configPath, backupPath } = installAndCreateBackup(USER_HOOK_CONFIG)

    // Without .bak, fail closed and leave the NUL bytes untouched.
    rmSync(backupPath, { force: true })
    writeFileSync(configPath, NUL_FILLED)
    expect(await grokHookService.removeAsync()).toMatchObject({
      state: 'error',
      failureKind: 'parse',
      configPath
    })
    expect(readFileSync(configPath).equals(NUL_FILLED)).toBe(true)

    // With a valid .bak, an empty or whitespace-only file (no NUL) may be the user's edit: fail closed.
    writeFileSync(backupPath, `${JSON.stringify(USER_HOOK_CONFIG, null, 2)}\n`, 'utf8')
    for (const blank of ['', '   \n']) {
      writeFileSync(configPath, blank, 'utf8')
      expect(await grokHookService.removeAsync()).toMatchObject({
        state: 'error',
        failureKind: 'parse',
        configPath
      })
      expect(readFileSync(configPath, 'utf8')).toBe(blank)
    }
  })

  it('ignores a symlinked .bak when recovering a NUL-filled config', async () => {
    const { configPath, backupPath, installedJson } = installAndCreateBackup()
    const realTarget = join(home, 'external-backup.json')
    writeFileSync(realTarget, installedJson, 'utf8')
    rmSync(backupPath, { force: true })
    try {
      symlinkSync(realTarget, backupPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        return
      }
      throw error
    }
    writeFileSync(configPath, NUL_FILLED)

    expect(await grokHookService.removeAsync()).toMatchObject({
      state: 'error',
      failureKind: 'parse',
      configPath
    })
    expect(readFileSync(configPath).equals(NUL_FILLED)).toBe(true)
  })

  it('does not recover from a nested backup unless crash-backup recovery is requested', async () => {
    const dir = join(home, 'nested')
    mkdirSync(dir, { recursive: true })
    const backup = join(dir, 'orca-status.json.bak')
    writeFileSync(backup, NUL_FILLED)
    writeFileSync(`${backup}.bak`, `${JSON.stringify(USER_HOOK_CONFIG, null, 2)}\n`, 'utf8')

    const snapshot = await readGrokHookConfigSnapshot(backup)
    expect(snapshot.config).toBeNull()
    expect(snapshot.unparsable).toBe(true)
  })

  it('does not delete a file concurrently rebuilt after reading the NUL snapshot', async () => {
    const { configPath, installedJson } = installAndCreateBackup()
    writeFileSync(configPath, NUL_FILLED)

    const snapshot = await readGrokHookConfigSnapshot(configPath, { recoverCrashBackup: true })
    expect(snapshot.config).not.toBeNull()
    expect(snapshot.raw).toBe(NUL_FILLED.toString('utf8'))

    // Another writer replaces the NUL bytes before the removal commits.
    writeFileSync(configPath, installedJson, 'utf8')
    const removed = await removeGrokHookConfigIfUnchanged(configPath, snapshot.raw!)

    expect(removed).toBe(false)
    expect(readFileSync(configPath, 'utf8')).toBe(installedJson)
  })

  it.runIf(process.platform === 'win32')(
    'removeAsync preserves a crash-NUL config while a live Windows peer owns Grok hooks',
    async () => {
      const { configPath, backupPath } = installAndCreateBackup()
      writeFileSync(configPath, NUL_FILLED)

      const ownersDir = join(home, '.orca', 'agent-hooks', 'grok-owners')
      mkdirSync(ownersDir, { recursive: true })
      const peerToken = randomUUID()
      writeFileSync(
        join(ownersDir, `owner-${peerToken}.json`),
        `${JSON.stringify({ token: peerToken, pid: process.pid })}\n`,
        'utf8'
      )

      const status = await grokHookService.removeAsync()

      expect(status).toMatchObject({ state: 'installed', configPath })
      expect(existsSync(configPath)).toBe(true)
      expect(existsSync(backupPath)).toBe(true)
    }
  )
})
