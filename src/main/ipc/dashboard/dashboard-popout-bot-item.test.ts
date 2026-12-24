import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({
  send: vi.fn(),
  reveal: vi.fn(),
  focus: vi.fn(),
  senderIs: vi.fn(),
  mainWindow: vi.fn()
}))

vi.mock('electron', () => ({
  app: { focus: calls.focus },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))
vi.mock('../../window/dashboard-popout-window', () => ({
  createOrFocusDashboardPopout: vi.fn(),
  closeDashboardPopout: vi.fn(),
  onDashboardPopoutOpenChanged: vi.fn()
}))
vi.mock('../../window/app-window-registry', () => ({
  appWindowOfKind: vi.fn(),
  mainWindow: calls.mainWindow,
  mainWindowWebContents: vi.fn(),
  senderIs: calls.senderIs
}))
vi.mock('../../window/app-window-routing', () => ({ sendToMainWindow: calls.send }))
vi.mock('../../window/activation/focus-existing-window', () => ({
  safelyRevealWindow: calls.reveal
}))
vi.mock('../../window/activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => false
}))
vi.mock('../../window/ownership/workspace-selection', () => ({ selectWorkspace: vi.fn() }))
vi.mock('../../startup/main-process-state', () => ({ mainProcessState: { core: {} } }))
vi.mock('../../runtime/window-ownership/workspace-identity-resolution', () => ({
  workspaceIdentityFor: vi.fn()
}))
vi.mock('../../core-desktop/native-settings-projection', () => ({
  createStoreNativeSettingsProjection: vi.fn()
}))
vi.mock('../ui', () => ({ isFullTrustUIRenderer: vi.fn() }))

import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { registerDashboardPopoutHandlers } from './dashboard-popout'

const ask = { botHostId: 'local', botId: 'bot-1', itemUid: 'item-1' }

function openBotItemHandler(enabled = true): (args: unknown) => void {
  const handlers = new Map<string, Parameters<IpcHandleRegistrar['handle']>[1]>()
  const store = {
    getSettings: () => ({ experimentalAgentDashboardPopout: enabled }),
    onSettingsChanged: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration reads only the two store members above.
  registerDashboardPopoutHandlers(store as unknown as Store, undefined, {
    handle: (channel, handler) => {
      handlers.set(channel, handler)
    }
  })
  return (args) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only event.sender.
    const event = { sender: {} } as Electron.IpcMainInvokeEvent
    handlers.get('dashboardPopout:openBotItem')!(event, args)
  }
}

describe('dashboardPopout:openBotItem', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    calls.senderIs.mockReturnValue(true)
    calls.mainWindow.mockReturnValue({ id: 'main' })
  })

  it('reveals the main window and hands it the item', () => {
    openBotItemHandler()(ask)

    expect(calls.senderIs).toHaveBeenCalledWith(expect.anything(), 'dashboard')
    expect(calls.reveal).toHaveBeenCalledWith({ id: 'main' })
    expect(calls.send).toHaveBeenCalledWith('ui:openDashboardBotItem', ask)
  })

  it('ignores another sender, a disabled dashboard, bad args and a missing main window', () => {
    calls.senderIs.mockReturnValueOnce(false)
    openBotItemHandler()(ask)
    openBotItemHandler(false)(ask)
    openBotItemHandler()({ botId: 1 })
    calls.mainWindow.mockReturnValueOnce(null)
    openBotItemHandler()(ask)

    expect(calls.send).not.toHaveBeenCalled()
    expect(calls.reveal).not.toHaveBeenCalled()
  })
})
