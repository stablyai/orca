import { createReconnectInput } from './pty-reconnect-input'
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
type InputProgress = { sent: number; settled: number }
const progress = new Map<string, InputProgress>()
let portOpen = false

function reportDropped(): void {
  if (!portOpen || !droppedReconnectInputPtyIds.size || !droppedReconnectInputListeners.size) {
    return
  }
  const ids = [...droppedReconnectInputPtyIds]
  droppedReconnectInputPtyIds.clear()
  droppedReconnectInputListeners.forEach((listener) => listener(ids))
}

const reconnect = createReconnectInput((id) => {
  droppedReconnectInputPtyIds.add(id)
  reportDropped()
})

export function observePtyReply<T>(
  reply: Promise<T>,
  terminal: (value: T) => { id: string; incarnationId?: string } | undefined
): Promise<T> {
  return direct ? reconnect.observe(reply, terminal) : reply
}

function beginInput(id: string): InputProgress {
  const state = progress.get(id) ?? { sent: 0, settled: 0 }
  if (!state.sent) {
    progress.set(id, state)
  }
  state.sent++
  return state
}

function settleInput(id: string, state: InputProgress, ok: boolean): void {
  // A later refusal can beat an earlier socket callback. Count replies in any order.
  if (++state.settled === state.sent) {
    progress.delete(id)
  }
  if (!ok) {
    droppedReconnectInputPtyIds.add(id)
    reportDropped()
  }
}

function forgetInput(payload: unknown): void {
  if (payload && typeof payload === 'object' && 'id' in payload && typeof payload.id === 'string') {
    progress.delete(payload.id)
    reconnect.forget(
      payload.id,
      'incarnationId' in payload && typeof payload.incarnationId === 'string'
        ? payload.incarnationId
        : undefined
    )
  }
}

if (direct) {
  backendUsageTransport.onConnectionChanged((connected) => {
    if (!connected) {
      portOpen = false
      reconnect.disconnected(progress.keys())
      progress.clear()
    }
  })
  onPortOpen((replacement, restarted) => {
    portOpen = true
    reconnect.connected(restarted)
    if (!replacement) {
      onStream('pty:exit', forgetInput)
      onStream('pty:detached', (payload) => {
        if (
          payload &&
          typeof payload === 'object' &&
          'id' in payload &&
          typeof payload.id === 'string'
        ) {
          reconnect.forget(payload.id)
        }
      })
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
        if (reconnect.settled(payload.id, payload.seq, payload.ok)) {
          return
        }
        const state = progress.get(payload.id)
        if (state && payload.seq > 0 && payload.seq <= state.sent) {
          settleInput(payload.id, state, payload.ok)
        }
      })
    }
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
  } else if (payload.inputKind !== 'driving') {
    sendStream({ t: 'pty', c: 'pty:write', p: payload })
  } else if (reconnect.tryHold(payload.id, payload.data) === undefined) {
    const state = beginInput(payload.id)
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
  const request = { ...payload, requireWriteSettlement: 'typing' }
  // Verified controls and chat sends own their failure UI.
  if (options?.requireWriteSettlement) {
    return !portOpen || reconnect.hasHold(id)
      ? false
      : invokePty<boolean>('pty:writeAccepted', request)
  }
  // Admit paste chunks before remount can retire the pane queue or strand Ctrl+C behind it.
  const held = reconnect.tryHold(id, data)
  if (held !== undefined) {
    return held
  }
  const state = beginInput(id)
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
  if (
    (channel === 'pty:kill' || channel === 'pty:killFenced') &&
    payload &&
    typeof payload === 'object' &&
    'id' in payload &&
    typeof payload.id === 'string'
  ) {
    reconnect.forget(
      payload.id,
      'expectedIncarnationId' in payload && typeof payload.expectedIncarnationId === 'string'
        ? payload.expectedIncarnationId
        : undefined
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The same registered IPC handler supplies the bridge's typed return value on both transports.
  return invokeDirect(channel, payload) as Promise<T>
}

export function subscribeToPty<T>(channel: string, callback: (payload: T) => void): () => void {
  if (!direct) {
    return subscribeToIpc(channel, (_event, payload: T) => callback(payload))
  }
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
    | 'writeAccepted'
    | 'onReconnected'
    | 'onShellRestored'
    | 'holdReconnectInput'
    | 'onDeliveryReset'
    | 'onDroppedReconnectInput'
    | 'reportLostPreviewInput'
    | 'onLostPreviewInput'
  >
> = direct
  ? {
      writeAccepted,
      onReconnected,
      onShellRestored: reconnect.onRestored,
      holdReconnectInput: reconnect.tryHold,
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
