import { BRACKETED_PASTE_START } from '#shared/terminal/input/terminal-bracketed-paste-text'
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

// A gap spans port replacement and pane reattachment. No key data survives the write.
const interrupted = new Map<string, { gap: number; until: number; heldAt?: number }>()
let gap = 0
const untilInputReturns: (() => void)[] = []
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
    line.heldAt = undefined
  } else {
    interrupted.set(id, { gap, until })
  }
  return first
}

function bindInterruptedLine(previous: string, id: string, starting = false): void {
  const line = interrupted.get(previous)
  if (line && previous !== id) {
    interrupted.delete(previous)
    // A new shell must receive its startup paste even inside the old typing burst.
    if (starting) {
      line.until = 0
    }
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
  return refuseBurst(id, data)
}

function refuseBurst(id: string, data: string): boolean {
  const line = interrupted.get(id)
  if (!line || data === '\x1b') {
    return false
  }
  if (data === '\x03' || Date.now() >= line.until) {
    if (parseAppSshPtyId(id)) {
      interrupted.delete(id)
    }
    return false
  }
  loseInput(id, endsLine(data))
  return true
}

// oxlint-disable no-control-regex -- terminal input includes Kitty and Win32 key reports.
const release = /^\x1b\[(?:[\d:]+;\d+:3(?:;[\d:]*)?u|\d+;\d+;\d+;0;\d+;\d+_)$/
const enter =
  /[\r\n\x0f]|\x1b\[(?:(?:13|57414)(?!;2(?::[12])?u)(?:[:;][:\d;]*)?u|27;(?!2;)\d+;13~|13;\d+;\d+;1;\d+;\d+_)/
const cancel = /^(?:\x03|\x1b\[99(?::[\d:]*)?;5(?::1)?(?:;[\d:]*)?u|\x1b\[67;\d+;3;1;\d+;\d+_)$/
// oxlint-enable no-control-regex

const refuseLineSuffix: NonNullable<PtyApi['refuseLineSuffix']> = (id, data, source) => {
  const line = interrupted.get(id)
  if (!line || release.test(data)) {
    return false
  }
  const automatic = source === 'submit' || source === 'paste' || source === 'bracketed'
  if (parseAppSshPtyId(id)) {
    return portOpen && source !== 'submit' && refuseBurst(id, data)
  }
  if (!portOpen) {
    if (automatic) {
      loseInput(id, false)
      return true
    }
    return false
  }
  if (source === 'press' && cancel.test(data)) {
    interrupted.delete(id)
    return false
  }
  const now = Date.now()
  const heldAt = line.heldAt
  line.heldAt = undefined
  if (source === 'bracketed') {
    line.until = 0
    return false
  }
  const burst = !automatic && refuseBurst(id, data)
  // A terminator in the interrupted burst is discarded, never a confirmation.
  if (source !== 'submit' && !enter.test(data)) {
    if (source === 'paste') {
      line.until = 0
    }
    return burst
  }
  if (!burst && source === 'press' && heldAt !== undefined && now - heldAt >= LINE_IDLE_MS) {
    interrupted.delete(id)
    return false
  }
  if (!burst && (source === 'press' || source === 'repeat')) {
    line.heldAt = now
  }
  droppedReconnectInputPtyIds.add(id)
  reportDropped()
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
      }
      portOpen = false
      for (const [id, line] of interrupted) {
        if (Date.now() >= line.until && parseAppSshPtyId(id)) {
          interrupted.delete(id)
        }
        line.heldAt = undefined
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
      // A phone can take control before the renderer hears about it. No connection was lost.
      const paused = 'paused' in payload && payload.paused === true
      settleInput(payload.id, state, payload.ok || paused)
    }
  })
  onPortOpen(() => {
    portOpen = true
    if (dispatcherReadySent) {
      sendStream({ t: 'pty', c: 'pty:rendererDispatcherReady' })
    }
    reportDropped()
    untilInputReturns.splice(0).forEach((run) => run())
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
  if (inputKind === 'launch' && data.startsWith(BRACKETED_PASTE_START)) {
    const line = interrupted.get(id)
    if (line) {
      line.heldAt = undefined
    }
  }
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
  let paused = false
  try {
    const reply = await invokePty<boolean | { ok: false; paused: true }>('pty:writeAccepted', {
      ...request,
      seq: state.sent
    })
    if (typeof reply === 'boolean') {
      ok = reply
    } else if (reply && typeof reply === 'object' && reply.ok === false && reply.paused === true) {
      paused = true
    }
    return ok
  } finally {
    if (progress.get(id) === state) {
      settleInput(id, state, ok || paused)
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
    | 'refuseLineSuffix'
    | 'refuseUnboundInput'
    | 'bindInterruptedLine'
    | 'writeAccepted'
    | 'onReconnected'
    | 'onDeliveryReset'
    | 'onDroppedReconnectInput'
    | 'reportLostPreviewInput'
    | 'onLostPreviewInput'
    | 'whenInputReturns'
  >
> = direct
  ? {
      onInputAvailability(listener) {
        startPtyDelivery()
        const offClose = backendUsageTransport.onConnectionChanged(() =>
          listener(portOpen || gap === 0)
        )
        const offOpen = onPortOpen(() => listener(true))
        return () => {
          offClose()
          offOpen()
        }
      },
      refuseLineSuffix: (id, data, source) =>
        (source === 'submit' || source === 'bracketed' || isPersonTypedTerminalInput(data)) &&
        refuseLineSuffix(id, data, source),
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
      whenInputReturns: (run) => {
        if (portOpen || gap === 0) {
          run()
        } else {
          untilInputReturns.push(run)
        }
      },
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
