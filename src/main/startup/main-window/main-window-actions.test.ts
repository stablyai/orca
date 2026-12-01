import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

vi.mock('electron', () => ({
  app: { focus: vi.fn(), isReady: () => true },
  clipboard: { writeText: vi.fn() },
  dialog: { showMessageBox: vi.fn() }
}))

import { mainProcessState } from '../main-process-state'
import { quitTeardownStartGate } from '../quit/quit-teardown-start-gate'
import { registerUpdaterService } from '../../updater/updater-service-slot'
import {
  focusExistingWindow,
  openSettingsFromSystemMenu,
  sendOpenWorktreePalette,
  setMainWindowOpener,
  showMainWindowFromTray
} from './main-window-actions'

function createFakeWindow(): {
  window: BrowserWindow
  show: ReturnType<typeof vi.fn>
  showInactive: ReturnType<typeof vi.fn>
  focus: ReturnType<typeof vi.fn>
  restore: ReturnType<typeof vi.fn>
  send: ReturnType<typeof vi.fn>
} {
  const show = vi.fn()
  const showInactive = vi.fn()
  const focus = vi.fn()
  const restore = vi.fn()
  const send = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the BrowserWindow surface exercised by main-window-actions
  const window = {
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: () => false,
    isAlwaysOnTop: () => false,
    show,
    showInactive,
    focus,
    restore,
    webContents: { id: 1, send, isDestroyed: () => false }
  } as unknown as BrowserWindow
  return { window, show, showInactive, focus, restore, send }
}

describe('main-window-actions update quit guards', () => {
  let quittingForUpdate = false
  let openWindow: ReturnType<typeof vi.fn<() => BrowserWindow>>

  beforeEach(() => {
    vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '')
    vi.stubEnv('ORCA_ORCAD_SIDECAR', '')
    vi.stubEnv('ORCA_E2E_HEADLESS', '')
    quittingForUpdate = false
    quitTeardownStartGate.resetForTests()
    mainProcessState.mainWindow = null
    mainProcessState.isQuitting = false
    openWindow = vi.fn<() => BrowserWindow>(() => createFakeWindow().window)
    setMainWindowOpener(openWindow)
    registerUpdaterService({
      getUpdateStatus: () => ({ state: 'idle' }),
      isQuittingForUpdate: () => quittingForUpdate,
      isNativeUpdateInstallUnderWay: () => quittingForUpdate,
      applyTeamPolicyBeforeQuit: () => {},
      applyAutomaticUpdatesSetting: () => {}
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    quitTeardownStartGate.resetForTests()
    mainProcessState.mainWindow = null
  })

  it('does not reveal an existing main window or open one from tray while quitting for update', () => {
    const fake = createFakeWindow()
    mainProcessState.mainWindow = fake.window
    quittingForUpdate = true

    showMainWindowFromTray()
    openSettingsFromSystemMenu()
    sendOpenWorktreePalette()
    focusExistingWindow()

    expect(fake.show).not.toHaveBeenCalled()
    expect(fake.showInactive).not.toHaveBeenCalled()
    expect(fake.focus).not.toHaveBeenCalled()
    expect(fake.send).not.toHaveBeenCalled()

    mainProcessState.mainWindow = null
    showMainWindowFromTray()
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('does not reveal or reopen a window from tray after quit teardown has started', () => {
    const fake = createFakeWindow()
    mainProcessState.mainWindow = fake.window
    quitTeardownStartGate.tryStart({ preventDefault: () => {} })

    showMainWindowFromTray()
    expect(fake.show).not.toHaveBeenCalled()
    expect(fake.showInactive).not.toHaveBeenCalled()

    mainProcessState.mainWindow = null
    showMainWindowFromTray()
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('reveals an existing window and opens one when not quitting', () => {
    const fake = createFakeWindow()
    mainProcessState.mainWindow = fake.window

    showMainWindowFromTray()
    expect(fake.show.mock.calls.length + fake.showInactive.mock.calls.length).toBeGreaterThan(0)

    mainProcessState.mainWindow = null
    showMainWindowFromTray()
    expect(openWindow).toHaveBeenCalledTimes(1)
  })
})
