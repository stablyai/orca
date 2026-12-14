import { ipcRenderer } from 'electron'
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
  OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL,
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
    ipcRenderer.on('ownership:changed', listener)
    return () => ipcRenderer.removeListener('ownership:changed', listener)
  },
  onMoved: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, notice: OwnershipMovedNotice): void =>
      callback(notice)
    ipcRenderer.on('ownership:moved', listener)
    return () => ipcRenderer.removeListener('ownership:moved', listener)
  },
  onMoveFailed: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, notice: OwnershipMoveFailedNotice): void =>
      callback(notice)
    ipcRenderer.on('ownership:moveFailed', listener)
    return () => ipcRenderer.removeListener('ownership:moveFailed', listener)
  },
  onCreatedElsewhere: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      notice: OwnershipCreatedElsewhereNotice
    ): void => callback(notice)
    ipcRenderer.on(OWNERSHIP_CREATED_ELSEWHERE_CHANNEL, listener)
    return () => ipcRenderer.removeListener(OWNERSHIP_CREATED_ELSEWHERE_CHANNEL, listener)
  },
  select: (workspace, options) => ipcRenderer.invoke('ownership:select', workspace, options),
  openBot: (request) => ipcRenderer.invoke('ownership:botOpen', request),
  onBotOpen: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: BotOpenRequest): void =>
      callback(request)
    ipcRenderer.on('ownership:botOpen', listener)
    return () => ipcRenderer.removeListener('ownership:botOpen', listener)
  },
  consumePendingBotOpen: () => ipcRenderer.invoke('ownership:consumePendingBotOpen'),
  onMoveRemoteFolderToNewWindow: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, ref: WindowWorkspaceRef): void =>
      callback(ref)
    ipcRenderer.on('ownership:moveRemoteFolderToNewWindow', listener)
    return () => ipcRenderer.removeListener('ownership:moveRemoteFolderToNewWindow', listener)
  },
  launchAgent: (request) => ipcRenderer.invoke(OWNERSHIP_LAUNCH_AGENT_CHANNEL, request),
  onLaunchAgent: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: OwnershipAgentLaunchRequest
    ): void => callback(request)
    ipcRenderer.on(OWNERSHIP_LAUNCH_AGENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(OWNERSHIP_LAUNCH_AGENT_CHANNEL, listener)
  },
  replyLaunchAgentResult: (ack) => {
    ipcRenderer.send(OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL, ack)
  },
  onRelease: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: OwnershipReleaseRequest): void =>
      callback(request)
    ipcRenderer.on('ownership:release', listener)
    return () => ipcRenderer.removeListener('ownership:release', listener)
  },
  onReleaseAborted: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { transferId: string }): void =>
      callback(payload)
    ipcRenderer.on('ownership:releaseAborted', listener)
    return () => ipcRenderer.removeListener('ownership:releaseAborted', listener)
  },
  onHeldInputSettled: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      notice: OwnershipHeldInputSettledNotice
    ): void => callback(notice)
    ipcRenderer.on(OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL, listener)
  },
  replyReleased: (response) => {
    ipcRenderer.send('ownership:released', response)
  }
}
