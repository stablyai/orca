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
  OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL,
  OWNERSHIP_DROP_HIGHLIGHT_CHANNEL,
  OWNERSHIP_TAB_SPOT_CHANNEL,
  OWNERSHIP_TAB_SPOT_ASKED_CHANNEL,
  OWNERSHIP_TAB_SPOT_ANSWER_CHANNEL,
  type TabSpotQuestion,
  OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL,
  OWNERSHIP_LIST_NOTES_SEND_TARGETS_CHANNEL,
  OWNERSHIP_NOTES_SEND_TARGETS_REPLY_CHANNEL,
  OWNERSHIP_NOTES_SEND_TARGETS_REQUEST_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_REPLY_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_REQUEST_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_SETTLED_CHANNEL,
  type OwnershipAgentLaunchRequest,
  type OwnershipCreatedElsewhereNotice,
  type OwnershipHeldInputSettledNotice,
  type OwnershipMoveFailedNotice,
  type OwnershipMovedNotice,
  type OwnershipNotesSendTargetsQuery,
  type OwnershipReleaseRequest,
  type OwnershipSendNotesSettledNotice,
  type OwnershipSendNotesToAgentRequest,
  type WindowDropHighlight
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  FLOATING_DRAG_ROW_PLATFORMS,
  OWNERSHIP_FLOATING_ROW_CHANNEL,
  OWNERSHIP_FLOATING_ROW_EVENT_CHANNEL,
  type FloatingRowEvent
} from '../../../shared/window-ownership/floating-drag-row-contract'
import type { WindowOwnershipApi } from './ownership-api'

export const ownershipApi: WindowOwnershipApi = {
  windowKey: readWindowKeyArgument(process.argv),
  windowKind: readWindowKindArgument(process.argv),
  get: () => ipcRenderer.invoke('ownership:get'),
  dropTarget: (x, y) => ipcRenderer.invoke('ownership:dropTarget', x, y),
  tabSpot: (x, y, tab) => ipcRenderer.invoke(OWNERSHIP_TAB_SPOT_CHANNEL, x, y, tab),
  onTabSpotAsked: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, question: TabSpotQuestion | null): void =>
      callback(question)
    return subscribeToIpc(OWNERSHIP_TAB_SPOT_ASKED_CHANNEL, listener)
  },
  answerTabSpot: (seq, spot) => ipcRenderer.send(OWNERSHIP_TAB_SPOT_ANSWER_CHANNEL, seq, spot),
  updateDropHighlight: (request) => {
    ipcRenderer.send(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL, request)
  },
  floatingRow: FLOATING_DRAG_ROW_PLATFORMS.includes(process.platform)
    ? {
        send: (message) => ipcRenderer.send(OWNERSHIP_FLOATING_ROW_CHANNEL, message),
        onEvent: (callback) => {
          const listener = (_event: Electron.IpcRendererEvent, event: FloatingRowEvent): void =>
            callback(event)
          return subscribeToIpc(OWNERSHIP_FLOATING_ROW_EVENT_CHANNEL, listener)
        }
      }
    : undefined,
  onDropHighlightChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: WindowDropHighlight | null): void =>
      callback(state)
    return subscribeToIpc(OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL, listener)
  },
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
  openBot: (request, pdfTurn) => ipcRenderer.invoke('ownership:botOpen', request, pdfTurn),
  cancelPdfPageOpen: (turn) => ipcRenderer.invoke('ownership:cancelPdfPageOpen', turn),
  onPdfPageOpenRevoked: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, handle: string): void => callback(handle)
    return subscribeToIpc('ownership:pdfPageOpenRevoked', listener)
  },
  claimPdfPageOpen: (handle) => ipcRenderer.invoke('ownership:claimPdfPageOpen', handle),
  releasePdfPageClaim: (handle) => ipcRenderer.invoke('ownership:releasePdfPageClaim', handle),
  finishPdfPageClaim: (handle) => ipcRenderer.invoke('ownership:finishPdfPageClaim', handle),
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
  listNotesSendTargets: (workspace) =>
    ipcRenderer.invoke(OWNERSHIP_LIST_NOTES_SEND_TARGETS_CHANNEL, workspace),
  onNotesSendTargetsRequest: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      query: OwnershipNotesSendTargetsQuery
    ): void => callback(query)
    return subscribeToIpc(OWNERSHIP_NOTES_SEND_TARGETS_REQUEST_CHANNEL, listener)
  },
  replyNotesSendTargets: (reply) => {
    ipcRenderer.send(OWNERSHIP_NOTES_SEND_TARGETS_REPLY_CHANNEL, reply)
  },
  sendNotesToAgent: (request) => ipcRenderer.invoke(OWNERSHIP_SEND_NOTES_TO_AGENT_CHANNEL, request),
  onSendNotesToAgentRequest: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: OwnershipSendNotesToAgentRequest
    ): void => callback(request)
    return subscribeToIpc(OWNERSHIP_SEND_NOTES_TO_AGENT_REQUEST_CHANNEL, listener)
  },
  replySendNotesToAgent: (reply) => {
    ipcRenderer.send(OWNERSHIP_SEND_NOTES_TO_AGENT_REPLY_CHANNEL, reply)
  },
  onSendNotesSettled: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      notice: OwnershipSendNotesSettledNotice
    ): void => callback(notice)
    return subscribeToIpc(OWNERSHIP_SEND_NOTES_TO_AGENT_SETTLED_CHANNEL, listener)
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
