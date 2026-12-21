import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  ipcHandles,
  ipcListeners,
  browserWindows,
  applyAutomaticUpdatesSetting,
  storeCtorSpy,
  isMultiProfileUiEnabled,
  getCliInstallStatus,
  shutdownWatchersOnce
} = vi.hoisted(() => {
  const windows: {
    isDestroyed: () => boolean
    webContents: { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
  }[] = []
  return {
    ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    ipcListeners: new Map<string, ((event: unknown, ...args: unknown[]) => void)[]>(),
    browserWindows: windows,
    applyAutomaticUpdatesSetting: vi.fn(),
    storeCtorSpy: vi.fn(),
    isMultiProfileUiEnabled: vi.fn(() => false),
    getCliInstallStatus: vi.fn(async () => ({ installed: false, path: null })),
    shutdownWatchersOnce: vi.fn(async () => {})
  }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => join(tmpdir(), `orca-native-ipc-${name}`),
    getAppPath: () => process.cwd(),
    getVersion: () => '1.0.0-test',
    on: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn(),
    quit: vi.fn()
  },
  BrowserWindow: {
    fromWebContents: () => null,
    getAllWindows: () => browserWindows
  },
  ipcMain: {
    handle: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      if (ipcHandles.has(channel)) {
        throw new Error(`Duplicate ipcMain.handle registration for ${channel}`)
      }
      ipcHandles.set(channel, listener)
    }),
    removeHandler: vi.fn((channel: string) => {
      ipcHandles.delete(channel)
    }),
    on: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      ipcListeners.set(channel, [...(ipcListeners.get(channel) ?? []), listener])
    }),
    removeAllListeners: vi.fn((channel: string) => {
      ipcListeners.delete(channel)
    })
  },
  powerMonitor: {
    on: vi.fn(),
    off: vi.fn()
  },
  powerSaveBlocker: {
    start: vi.fn(() => 1),
    stop: vi.fn(),
    isStarted: vi.fn(() => false)
  },
  systemPreferences: {
    subscribeNotification: vi.fn(() => 1),
    unsubscribeNotification: vi.fn()
  }
}))

vi.mock('../persistence/loading-store/store', () => ({
  Store: class {
    constructor() {
      storeCtorSpy()
      throw new Error('Store must never open on Electron main in backend mode')
    }
  }
}))

vi.mock('../updater/updater-service-slot', () => ({
  getLoadedUpdateStatus: () => ({ state: 'idle' }),
  loadUpdaterService: vi.fn(),
  applyAutomaticUpdatesSetting
}))

vi.mock('../orca-profiles/profile-ui-scope', () => ({
  isMultiProfileUiEnabled
}))

vi.mock('../ipc/cli', () => ({
  registerCliHandlers: (ipc: { handle: (ch: string, fn: () => unknown) => void }) => {
    ipc.handle('cli:getInstallStatus', () => getCliInstallStatus())
    ipc.handle('cli:install', () => ({ ok: true }))
    ipc.handle('cli:remove', () => ({ ok: true }))
    ipc.handle('cli:getWslInstallStatus', () => ({ installed: false }))
    ipc.handle('cli:installWsl', () => ({ ok: true }))
    ipc.handle('cli:removeWsl', () => ({ ok: true }))
  }
}))

vi.mock('./quit/filesystem-watcher-quit-shutdown', () => ({ shutdownWatchersOnce }))

import { computerAwakeSettingsForMode } from '../../shared/app-lifecycle/computer-awake-mode'
import { LEGACY_TAB_SWITCH_BINDINGS } from '../../shared/keybindings/definitions'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { mainProcessState as state } from './main-process-state'
import { registerBackendNativeIpc } from './backend-native-ipc'

describe('registerBackendNativeIpc', () => {
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-backend-native-ipc-'))
    ipcHandles.clear()
    ipcListeners.clear()
    browserWindows.length = 0
    applyAutomaticUpdatesSetting.mockClear()
    storeCtorSpy.mockClear()
    shutdownWatchersOnce.mockClear()
    state.store = null
    state.core.keybindings = null
    state.agentAwakeService = null
    state.crashReports = null
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('registers Store-free native channels, answers cold-boot invokes, syncs nativeSettings, and cleans up on dispose', async () => {
    const nativeSettings = createDetachedNativeSettingsProjection(tempRoot)
    const winSend = vi.fn()
    browserWindows.push({
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send: winSend }
    })

    const userDataPath = join(tempRoot, 'user-data')
    mkdirSync(userDataPath, { recursive: true })
    writeFileSync(
      join(userDataPath, 'orca-profile-index.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeProfileId: 'work',
        profiles: [
          {
            id: 'work',
            name: 'Work',
            kind: 'local',
            avatar: { kind: 'initials', initials: 'W', color: 'neutral' },
            createdAt: 1,
            updatedAt: 1,
            lastOpenedAt: 1
          }
        ]
      }),
      'utf8'
    )

    const dispose = registerBackendNativeIpc({
      nativeSettings,
      canonicalUserDataPath: userDataPath,
      profileUserDataPath: userDataPath,
      homePath: tempRoot
    })

    const fakeEvent = { sender: { id: 1, isDestroyed: () => false } }

    try {
      expect(storeCtorSpy).not.toHaveBeenCalled()
      expect(state.store).toBeNull()
      const initialKeybindings = state.core.keybindings
      expect(initialKeybindings).not.toBeNull()
      expect(state.agentAwakeService).not.toBeNull()
      expect(state.crashReports).not.toBeNull()

      // Cold-boot native channels answer without loading BrowserHub or Store.
      await expect(ipcHandles.get('browser:listSignInImportOffers')!(fakeEvent)).resolves.toEqual(
        []
      )
      await expect(ipcHandles.get('browser:listPasskeyRequests')!(fakeEvent)).resolves.toEqual([])
      await expect(
        ipcHandles.get('fs:watchWorktree')!(fakeEvent, {
          worktreePath: tempRoot,
          connectionId: 'remote-1'
        })
      ).resolves.toBeUndefined()
      expect(ipcHandles.has('fs:unwatchWorktree')).toBe(true)

      const keybindingsSnapshot = await ipcHandles.get('keybindings:get')!(fakeEvent)
      expect(keybindingsSnapshot).toMatchObject({
        path: join(tempRoot, '.orca', 'keybindings.json'),
        overrides: state.core.keybindings?.getOverrides()
      })

      expect(ipcHandles.get('agentAwake:getStatus')!(fakeEvent)).toEqual({
        mode: 'off',
        active: false
      })
      expect(ipcHandles.has('agentAwake:needsScreenOn')).toBe(true)

      expect(ipcHandles.get('updater:getStatus')!(fakeEvent)).toEqual({ state: 'idle' })
      await expect(ipcHandles.get('cli:getInstallStatus')!(fakeEvent)).resolves.toEqual({
        installed: false,
        path: null
      })
      await expect(ipcHandles.get('orcaProfiles:list')!(fakeEvent)).resolves.toMatchObject({
        activeProfileId: 'work',
        profiles: [expect.objectContaining({ id: 'work', name: 'Work', kind: 'local' })],
        multiProfileUi: false
      })
      expect(ipcHandles.get('app:isProfileStateSaveDelayed')!(fakeEvent)).toBe(false)
      await expect(ipcHandles.get('memory:resourceWindowVisible')!(fakeEvent)).resolves.toBe(false)
      expect(ipcHandles.has('memory:countHiddenBrowserPages')).toBe(true)
      expect(ipcHandles.has('settings:listFonts')).toBe(true)
      expect(ipcHandles.has('ui:performNativeSelectionAction')).toBe(true)
      expect(ipcListeners.has('ui:performNativePaste')).toBe(true)
      expect(ipcListeners.has('crashReports:recordBreadcrumb')).toBe(true)
      await expect(ipcHandles.get('crashReports:getLatestPending')!(fakeEvent)).resolves.toBeNull()
      if (process.platform !== 'win32') {
        expect(ipcHandles.get('wslMove:listPendingRendererRewrites')!(fakeEvent)).toEqual([])
        expect(ipcHandles.get('wslDriveUnc:listPendingRendererRewrites')!(fakeEvent)).toEqual([])
      }

      // First settings snapshot rebuilds keybindings for legacy seeds and syncs updater/agentAwake.
      nativeSettings.applySettings({
        ...nativeSettings.getSettings(),
        tabSwitchKeybindingSeed: 'legacy',
        automaticUpdateMode: 'off',
        ...computerAwakeSettingsForMode('auto')
      })
      const expectedLegacy = expect.objectContaining({
        overrides: expect.objectContaining(LEGACY_TAB_SWITCH_BINDINGS)
      })
      expect(state.core.keybindings).not.toBe(initialKeybindings)
      await expect(ipcHandles.get('keybindings:get')!(fakeEvent)).resolves.toEqual(expectedLegacy)
      await vi.waitFor(() =>
        expect(winSend).toHaveBeenCalledWith('keybindings:changed', expectedLegacy)
      )
      expect(applyAutomaticUpdatesSetting).toHaveBeenCalledTimes(1)
      expect(ipcHandles.get('agentAwake:getStatus')!(fakeEvent)).toEqual({
        mode: 'auto',
        active: false
      })
      expect(winSend).toHaveBeenCalledWith('agentAwake:changed', { mode: 'auto', active: false })
      expect(storeCtorSpy).not.toHaveBeenCalled()
    } finally {
      dispose()
    }

    expect(ipcHandles.size).toBe(0)
    expect(ipcListeners.size).toBe(0)
    expect(state.core.keybindings).toBeNull()
    expect(state.agentAwakeService).toBeNull()
    await vi.waitFor(() => expect(shutdownWatchersOnce).toHaveBeenCalledTimes(1))

    // Disposed subscriptions stop reacting to subsequent settings snapshots.
    applyAutomaticUpdatesSetting.mockClear()
    nativeSettings.applySettings({
      ...nativeSettings.getSettings(),
      automaticUpdateMode: 'auto'
    })
    expect(applyAutomaticUpdatesSetting).not.toHaveBeenCalled()
  })
})
