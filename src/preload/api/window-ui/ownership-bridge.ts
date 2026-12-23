import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { BotOpenRequest } from '../../../shared/window-ownership/bot-open-request'
import type {
  WindowOwnershipSnapshot,
  WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import {
  readWindowKeyArgument,
  readWindowKindArgument
} from '../../../shared/window-ownership/window-identity-arguments'
import {
  OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
  OWNERSHIP_GET_BOT_VIEW_STATE_CHANNEL,
  OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL,
  OWNERSHIP_OPEN_BOT_VIEW_CHANNEL,
  OWNERSHIP_SAVE_BOT_VIEW_STATE_CHANNEL,
  OWNERSHIP_UPDATE_BOT_VIEW_TITLE_CHANNEL,
  type OwnershipAgentLaunchRequest,
  type OwnershipCreatedElsewhereNotice,
  type OwnershipHeldInputSettledNotice,
  type OwnershipMoveFailedNotice,
  type OwnershipMovedNotice,
  type OwnershipReleaseRequest
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { WindowOwnershipApi } from './ownership-api'

export const ownershipApi: WindowOwnershipApi = {
  windowKey: readWindowKeyArgument(process.argv),
  windowKind: readWindowKindArgument(process.argv),
  get: () => ipcRenderer.invoke('ownership:get'),
  dropTarget: (x, y) => ipcRenderer.invoke('ownership:dropTarget', x, y),
  listOtherWindowTabs: () => ipcRenderer.invoke('ownership:listOtherWindowTabs'),
  onChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: WindowOwnershipSnapshot): void =>
      callback(snapshot)
    return subscribeToIpc('ownership:changed', listener)
  },
  onMoved: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, notice: OwnershipMovedNotice): void =>
      callback(notice)
    return subscribeToIpc('ownership:moved', listener)
  },
  onMoveFailed: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, notice: OwnershipMoveFailedNotice): void =>
      callback(notice)
    return subscribeToIpc('ownership:moveFailed', listener)
  },
  onCreatedElsewhere: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      notice: OwnershipCreatedElsewhereNotice
    ): void => callback(notice)
    return subscribeToIpc(OWNERSHIP_CREATED_ELSEWHERE_CHANNEL, listener)
  },
  select: (workspace, options) => ipcRenderer.invoke('ownership:select', workspace, options),
  openBot: (request) => ipcRenderer.invoke('ownership:botOpen', request),
  openBotView: (target, options) =>
    ipcRenderer.invoke(OWNERSHIP_OPEN_BOT_VIEW_CHANNEL, target, options),
  getBotViewState: () => ipcRenderer.invoke(OWNERSHIP_GET_BOT_VIEW_STATE_CHANNEL),
  saveBotViewState: (payload) => ipcRenderer.invoke(OWNERSHIP_SAVE_BOT_VIEW_STATE_CHANNEL, payload),
  updateBotViewTitle: (title) => ipcRenderer.invoke(OWNERSHIP_UPDATE_BOT_VIEW_TITLE_CHANNEL, title),
  onBotOpen: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: BotOpenRequest): void =>
      callback(request)
    return subscribeToIpc('ownership:botOpen', listener)
  },
  consumePendingBotOpen: () => ipcRenderer.invoke('ownership:consumePendingBotOpen'),
  onMoveRemoteFolderToNewWindow: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, ref: WindowWorkspaceRef): void =>
      callback(ref)
    return subscribeToIpc('ownership:moveRemoteFolderToNewWindow', listener)
  },
  onOpenRemoteBotInNewWindow: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, ref: WindowWorkspaceRef): void =>
      callback(ref)
    return subscribeToIpc('ownership:openRemoteBotInNewWindow', listener)
  },
  launchAgent: (request) => ipcRenderer.invoke(OWNERSHIP_LAUNCH_AGENT_CHANNEL, request),
  onLaunchAgent: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: OwnershipAgentLaunchRequest
    ): void => callback(request)
    return subscribeToIpc(OWNERSHIP_LAUNCH_AGENT_CHANNEL, listener)
  },
  replyLaunchAgentResult: (ack) => {
    ipcRenderer.send(OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL, ack)
  },
  onRelease: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: OwnershipReleaseRequest): void =>
      callback(request)
    return subscribeToIpc('ownership:release', listener)
  },
  onReleaseAborted: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { transferId: string }): void =>
      callback(payload)
    return subscribeToIpc('ownership:releaseAborted', listener)
  },
  onHeldInputSettled: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      notice: OwnershipHeldInputSettledNotice
    ): void => callback(notice)
    return subscribeToIpc(OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL, listener)
  },
  replyReleased: (response) => {
    ipcRenderer.send('ownership:released', response)
  }
}
