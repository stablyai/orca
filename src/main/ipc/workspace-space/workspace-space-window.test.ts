import { beforeEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { BACKEND_RUNTIME_CORE_IPC_HOST_METHOD } from '../../../shared/backend/backend-runtime-contract'

const mocks = vi.hoisted(() => ({
  ipcHandles: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
  openSpaceWindow: vi.fn(),
  sendToMainWindow: vi.fn(),
  sendToAllFullWindows: vi.fn(),
  sendToSenderWindow: vi.fn(),
  safelyRevealWindow: vi.fn(),
  spaceSend: vi.fn(),
  mainSend: vi.fn(),
  browserWinSend: vi.fn(),
  webContentsById: new Map<
    number,
    { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
  >(),
  fullTrustSender: { id: 1 },
  spaceSender: { id: 2 },
  untrustedSender: { id: 3 }
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: mocks.browserWinSend } }]
  },
  ipcMain: {
    handle: vi.fn(
      (channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
        mocks.ipcHandles.set(channel, listener)
      }
    ),
    removeHandler: vi.fn((channel: string) => {
      mocks.ipcHandles.delete(channel)
    }),
    on: vi.fn(),
    removeAllListeners: vi.fn()
  },
  webContents: {
    fromId: (id: number) => mocks.webContentsById.get(id) ?? null
  }
}))

vi.mock('../ui', () => ({
  isFullTrustUIRenderer: (sender: unknown) => sender === mocks.fullTrustSender
}))

vi.mock('../../window/workspace-space-window', () => ({
  createOrFocusWorkspaceSpaceWindow: mocks.openSpaceWindow
}))

vi.mock('../../window/app-window-registry', () => ({
  appWindowOfKind: (kind: string) =>
    kind === 'space' ? { webContents: { send: mocks.spaceSend } } : null,
  mainWindow: () => ({ webContents: { send: mocks.mainSend } }),
  senderIs: (sender: unknown, kind: string) => kind === 'space' && sender === mocks.spaceSender
}))

vi.mock('../../window/app-window-routing', () => ({
  sendToMainWindow: mocks.sendToMainWindow,
  sendToAllFullWindows: mocks.sendToAllFullWindows,
  sendToSenderWindow: mocks.sendToSenderWindow
}))

vi.mock('../../window/activation/focus-existing-window', () => ({
  safelyRevealWindow: mocks.safelyRevealWindow
}))

vi.mock('../../window/activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => true
}))

import {
  WORKSPACE_SPACE_WINDOW_IPC_CHANNELS,
  registerLazyWorkspaceSpaceWindowHandlers
} from '../register-core-handlers/lazy-secondary-ipc-handlers'
import { createBackendRuntimeForwarder } from '../runtime-client/backend-runtime-forwarding'

beforeEach(() => {
  mocks.ipcHandles.clear()
  mocks.webContentsById.clear()
  vi.clearAllMocks()
})

it('relays all 7 Space window channels in main using NativeSettingsProjection without Store', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed through to createOrFocusWorkspaceSpaceWindow.
  const nativeSettings = { getSettings: () => ({}) } as unknown as NativeSettingsProjection
  const getKeybindings = () => ({ openSpace: 'Cmd+Shift+S' })

  registerLazyWorkspaceSpaceWindowHandlers(nativeSettings, getKeybindings)
  expect(new Set(mocks.ipcHandles.keys())).toEqual(new Set(WORKSPACE_SPACE_WINDOW_IPC_CHANNELS))

  const invoke = (
    channel: (typeof WORKSPACE_SPACE_WINDOW_IPC_CHANNELS)[number],
    sender: { id: number },
    ...args: unknown[]
  ) =>
    mocks.ipcHandles.get(channel)!(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Space relay handlers only inspect event.sender.
      { sender } as unknown as IpcMainInvokeEvent,
      ...args
    )

  await invoke('workspaceSpace:openWindow', mocks.untrustedSender)
  expect(mocks.openSpaceWindow).not.toHaveBeenCalled()

  await invoke('workspaceSpace:openWindow', mocks.fullTrustSender)
  expect(mocks.openSpaceWindow).toHaveBeenCalledWith(nativeSettings, getKeybindings)

  await invoke('workspaceSpace:publishWindowState', mocks.fullTrustSender, { ready: true })
  expect(mocks.spaceSend).toHaveBeenCalledWith('workspaceSpace:windowState', { ready: true })

  await invoke('workspaceSpace:requestWindowState', mocks.spaceSender)
  expect(mocks.sendToMainWindow).toHaveBeenCalledWith('workspaceSpace:windowStateRequested')

  await invoke('workspaceSpace:revealWorktree', mocks.spaceSender, 'wt-1', 'local')
  expect(mocks.mainSend).toHaveBeenCalledWith(
    'workspaceSpace:revealWorktree',
    'wt-1',
    'local',
    undefined
  )

  await invoke('workspaceSpace:requestWorktreeRefresh', mocks.spaceSender)
  expect(mocks.sendToMainWindow).toHaveBeenCalledWith('workspaceSpace:worktreeRefreshRequested')

  await invoke('workspaceSpace:requestIssueRefresh', mocks.spaceSender, 'wt-1', 'local')
  expect(mocks.sendToMainWindow).toHaveBeenCalledWith(
    'workspaceSpace:issueRefreshRequested',
    'wt-1',
    'local'
  )

  await invoke('workspaceSpace:publishWindowAnalysis', mocks.spaceSender, { scannedAt: 1 })
  expect(mocks.sendToMainWindow).toHaveBeenCalledWith('workspaceSpace:windowAnalysis', {
    scannedAt: 1
  })
})

it('routes workspaceCleanup:runFinished to all full windows and keeps cleanup/Space progress sender-scoped', async () => {
  const forwarder = createBackendRuntimeForwarder({ callRuntimeControl: vi.fn() })
  const target = { isDestroyed: () => false, send: vi.fn() }
  mocks.webContentsById.set(55, target)

  await forwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
    op: 'send',
    senderId: null,
    channel: 'workspaceCleanup:runFinished',
    args: [{ id: 'run-1' }]
  })
  expect(mocks.sendToAllFullWindows).toHaveBeenCalledWith('workspaceCleanup:runFinished', {
    id: 'run-1'
  })

  await forwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
    op: 'send',
    senderId: 55,
    channel: 'workspaceCleanup:scanProgress',
    args: [{ scanId: 's1' }]
  })
  await forwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
    op: 'send',
    senderId: 55,
    channel: 'workspaceSpace:progress',
    args: [{ scanId: 's2' }]
  })
  expect(mocks.sendToSenderWindow).toHaveBeenCalledWith(target, 'workspaceCleanup:scanProgress', {
    scanId: 's1'
  })
  expect(mocks.sendToSenderWindow).toHaveBeenCalledWith(target, 'workspaceSpace:progress', {
    scanId: 's2'
  })

  // Null senderId must never broadcast sender-scoped progress to all windows.
  const senderWindowCallsBeforeNullSender = mocks.sendToSenderWindow.mock.calls.length
  await forwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
    op: 'send',
    senderId: null,
    channel: 'workspaceCleanup:scanProgress',
    args: [{ scanId: 'orphan' }]
  })
  await forwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
    op: 'send',
    senderId: null,
    channel: 'workspaceSpace:progress',
    args: [{ scanId: 'orphan' }]
  })
  expect(mocks.sendToSenderWindow).toHaveBeenCalledTimes(senderWindowCallsBeforeNullSender)
  expect(mocks.browserWinSend).not.toHaveBeenCalled()
})
