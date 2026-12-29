import { isPersonTypedTerminalInput } from '#shared/terminal/input/terminal-untyped-input'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { readWindowKindArgument } from '#shared/window-ownership/window-identity-arguments'
import { ipcRenderer } from 'electron'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND as direct } from '#shared/backend/desktop-core-owner-switch'
import {
  backendUsageTransport,
  invokeDirect,
  onPortOpen,
  onReconnected,
  onStream,
  sendStream,
  streamListenerCount
} from '../../usage/backend-port-client'
import type { PtyApi } from './pty-api'
import { subscribeToIpc } from '../subscribe-to-ipc'

const droppedReconnectInputPtyIds = new Set<string>()
const droppedReconnectInputListeners = new Set<(ptyIds: string[]) => void>()
let dispatcherReadySent = false
type InputProgress = { sent: number; settled: number; endsLine: boolean }
const progress = new Map<string, InputProgress>()
let portOpen = false
let attachedInputIds: (() => string[]) | undefined
const awaitingAttach = new Set<string>()

// A gap spans port replacement and pane reattachment. No key data survives the write.
const interrupted = new Map<string, { gap: number; until: number }>()
let gap = 0
const LINE_IDLE_MS = 700

function endsLine(data: string): boolean {
  return data.endsWith('\r') || data.endsWith('\n') || data.endsWith('\x03')
}

function interruptLine(id: string, ended: boolean): boolean {
  const line = interrupted.get(id)
  const first = line?.gap !== gap
  const until = ended ? 0 : Date.now() + LINE_IDLE_MS
  if (line) {
    line.gap = gap
    line.until = until
  } else {
    interrupted.set(id, { gap, until })
  }
  return first
}

function bindInterruptedLine(previous: string, id: string): void {
  awaitingAttach.delete(id)
  const line = interrupted.get(previous)
  if (line && previous !== id) {
    interrupted.delete(previous)
    interrupted.set(id, line)
  }
}

function loseInput(id: string, ended: boolean): void {
  if (interruptLine(id, ended)) {
    droppedReconnectInputPtyIds.add(id)
    reportDropped()
  }
}

function refuseInterruptedInput(id: string, data: string): boolean {
  if (!portOpen) {
    loseInput(id, endsLine(data))
    return true
  }
  return refuseLineSuffix(id, data)
}

function refuseLineSuffix(id: string, data: string): boolean {
  const line = interrupted.get(id)
  if (!portOpen || !line || data === '\x1b') {
    return false
  }
  if (data === '\x03' || Date.now() >= line.until) {
    interrupted.delete(id)
    return false
  }
  loseInput(id, endsLine(data))
  return true
}

function reportDropped(): void {
  if (
    (!portOpen && gap === 0) ||
    !droppedReconnectInputPtyIds.size ||
    !droppedReconnectInputListeners.size
  ) {
    return
  }
  const ids = [...droppedReconnectInputPtyIds]
  droppedReconnectInputPtyIds.clear()
  droppedReconnectInputListeners.forEach((listener) => listener(ids))
}

function beginInput(id: string, data: string): InputProgress {
  const state = progress.get(id) ?? { sent: 0, settled: 0, endsLine: false }
  if (!state.sent) {
    progress.set(id, state)
  }
  state.endsLine = endsLine(data)
  state.sent++
  return state
}

function settleInput(id: string, state: InputProgress, ok: boolean): void {
  // A later refusal can beat an earlier socket callback. Count replies in any order.
  if (++state.settled === state.sent) {
    progress.delete(id)
  }
  if (!ok) {
    loseInput(id, state.endsLine)
  }
}

function forgetInput(payload: unknown): void {
  if (payload && typeof payload === 'object' && 'id' in payload && typeof payload.id === 'string') {
    progress.delete(payload.id)
    interrupted.delete(payload.id)
    awaitingAttach.delete(payload.id)
    droppedReconnectInputPtyIds.delete(payload.id)
  }
}

function startPtyDelivery(): void {
  if (streamListenerCount('pty:inputSettled')) {
    return
  }
  backendUsageTransport.onConnectionChanged((connected, detail) => {
    if (detail?.initial) {
      portOpen = connected
      return
    }
    if (!connected) {
      if (portOpen) {
        gap++
        for (const id of attachedInputIds?.() ?? []) {
          awaitingAttach.add(id)
        }
      }
      portOpen = false
      for (const [id, line] of interrupted) {
        if (Date.now() >= line.until) {
          interrupted.delete(id)
        }
      }
      for (const [id, state] of progress) {
        if (interruptLine(id, state.endsLine)) {
          droppedReconnectInputPtyIds.add(id)
        }
      }
      progress.clear()
      reportDropped()
    }
  })
  onStream('pty:exit', forgetInput)
  onStream('pty:inputSettled', (payload) => {
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('id' in payload) ||
      typeof payload.id !== 'string' ||
      !('seq' in payload) ||
      typeof payload.seq !== 'number' ||
      !('ok' in payload) ||
      typeof payload.ok !== 'boolean'
    ) {
      return
    }
    const state = progress.get(payload.id)
    if (state && payload.seq > 0 && payload.seq <= state.sent) {
      settleInput(payload.id, state, payload.ok)
    }
  })
  onPortOpen(() => {
    portOpen = true
    if (dispatcherReadySent) {
      sendStream({ t: 'pty', c: 'pty:rendererDispatcherReady' })
    }
    reportDropped()
  })
}

export function sendPty(channel: string, ...args: [] | [unknown]): void {
  if (!direct) {
    ipcRenderer.send(channel, ...args)
    return
  }
  if (channel === 'pty:rendererDispatcherReady') {
    dispatcherReadySent = true
  }
  sendStream({ t: 'pty', c: channel, p: args[0] })
}

export function writePty(payload: {
  id: string
  data: string
  inputKind: TerminalInputKind
}): void {
  if (!direct) {
    ipcRenderer.send('pty:write', payload)
  } else if (
    payload.inputKind !== 'driving' ||
    !isPersonTypedTerminalInput(payload.data, { excludeQueryReplies: false })
  ) {
    sendStream({ t: 'pty', c: 'pty:write', p: payload })
  } else if (!refuseInterruptedInput(payload.id, payload.data)) {
    const state = beginInput(payload.id, payload.data)
    try {
      if (sendStream({ t: 'pty', c: 'pty:write', p: { ...payload, seq: state.sent } })) {
        return
      }
    } catch {
      // The port can close before its close event reaches this document.
    }
    settleInput(payload.id, state, false)
  }
}

const writeAccepted: PtyApi['writeAccepted'] = async (id, data, inputKind, options) => {
  const payload = { id, data, inputKind, ...options }
  if (inputKind !== 'driving' || (!options?.requireWriteSettlement && parseAppSshPtyId(id))) {
    return invokePty<boolean>('pty:writeAccepted', payload)
  }
  if (!isPersonTypedTerminalInput(data, { excludeQueryReplies: false })) {
    return portOpen ? invokePty<boolean>('pty:writeAccepted', payload) : false
  }
  const request = { ...payload, requireWriteSettlement: 'typing' }
  // Verified controls and chat sends own their failure UI.
  if (options?.requireWriteSettlement) {
    return portOpen ? invokePty<boolean>('pty:writeAccepted', request) : false
  }
  if (refuseInterruptedInput(id, data)) {
    return false
  }
  const state = beginInput(id, data)
  let ok = false
  try {
    ok = await invokePty<boolean>('pty:writeAccepted', request)
    return ok
  } finally {
    if (progress.get(id) === state) {
      settleInput(id, state, ok)
    }
  }
}

export function invokePty<T>(channel: string, payload: unknown): Promise<T> {
  if (!direct) {
    return ipcRenderer.invoke(channel, payload)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The same registered IPC handler supplies the bridge's typed return value on both transports.
  return invokeDirect(channel, payload) as Promise<T>
}

export function subscribeToPty<T>(channel: string, callback: (payload: T) => void): () => void {
  if (!direct) {
    return subscribeToIpc(channel, (_event, payload: T) => callback(payload))
  }
  startPtyDelivery()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Port demux checks the channel and direction before dispatching the registered handler's payload.
  return onStream(channel, (payload) => callback(payload as T))
}

export function getPtyDataListenerCount(): number {
  return direct ? streamListenerCount('pty:data') : ipcRenderer.listenerCount('pty:data')
}

function onDeliveryReset(listener: () => void): () => void {
  return onPortOpen((replacement) => {
    if (replacement) {
      listener()
    }
  })
}

function onDroppedReconnectInput(listener: (ptyIds: string[]) => void): () => void {
  droppedReconnectInputListeners.add(listener)
  reportDropped()
  return () => {
    droppedReconnectInputListeners.delete(listener)
  }
}

export const ptyReconnectApi: Partial<
  Pick<
    PtyApi,
    | 'onInputAvailability'
    | 'awaitingInputAttach'
    | 'resumePreviewInput'
    | 'refuseLineSuffix'
    | 'refuseUnboundInput'
    | 'bindInterruptedLine'
    | 'writeAccepted'
    | 'onReconnected'
    | 'onDeliveryReset'
    | 'onDroppedReconnectInput'
    | 'reportLostPreviewInput'
    | 'onLostPreviewInput'
  >
> = direct
  ? {
      onInputAvailability(listener, attachedIds) {
        startPtyDelivery()
        if (attachedIds) {
          attachedInputIds = attachedIds
        }
        const offClose = backendUsageTransport.onConnectionChanged(() =>
          listener(portOpen || gap === 0)
        )
        const offOpen = onPortOpen(() => listener(true))
        return () => {
          if (attachedIds) {
            attachedInputIds = undefined
          }
          offClose()
          offOpen()
        }
      },
      awaitingInputAttach: (id) => awaitingAttach.has(id),
      resumePreviewInput(id, suspendedAt) {
        const line = interrupted.get(id)
        if (line && line.until > suspendedAt) {
          // Only time with a focused terminal counts toward the idle cutoff.
          line.until = Date.now() + Math.min(LINE_IDLE_MS, line.until - suspendedAt)
        }
      },
      refuseLineSuffix: (id, data) =>
        isPersonTypedTerminalInput(data) && refuseLineSuffix(id, data),
      refuseUnboundInput: (id, data) =>
        typeof data === 'string'
          ? isPersonTypedTerminalInput(data, { excludeQueryReplies: false }) &&
            interruptLine(id, endsLine(data))
          : interruptLine(id, data.endsLine),
      bindInterruptedLine,
      writeAccepted,
      onReconnected,
      onDeliveryReset,
      onDroppedReconnectInput,
      ...(readWindowKindArgument(process.argv) === 'dashboard'
        ? {
            reportLostPreviewInput: (id: string): void =>
              ipcRenderer.send('dashboard:lostPreviewInput', id)
          }
        : {
            onLostPreviewInput: (listener: (id: string) => void) =>
              subscribeToIpc('dashboard:lostPreviewInput', (_event, id: string) => listener(id))
          })
    }
  : {}
