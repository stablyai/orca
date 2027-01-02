import { isPersonTypedTerminalInput } from '#shared/terminal/input/terminal-untyped-input'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { isInputAck } from '#shared/terminal/input/numbered-input'
import { readWindowKindArgument } from '#shared/window-ownership/window-identity-arguments'
import { ipcRenderer } from 'electron'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND as direct } from '#shared/backend/desktop-core-owner-switch'
import {
  backendRun,
  backendUsageTransport,
  invokeDirect,
  onPortOpen,
  onReconnected,
  onStream,
  sendStream,
  streamListenerCount
} from '../../usage/backend-port-client'
import type { PtyFencedTerminationOutcome } from '#shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { PtyApi } from './pty-api'
import { PtyInputJournals, WAIT_LIMIT_MS } from './pty-input-journals'
import { subscribeToIpc } from '../subscribe-to-ipc'

const droppedReconnectInputPtyIds = new Set<string>()
const droppedReconnectInputListeners = new Set<(ptyIds: string[]) => void>()
let dispatcherReadySent = false
type InputProgress = { sent: number; settled: number; endsLine: boolean }
const progress = new Map<string, InputProgress>()
let portOpen = false
let portOpenedAt = 0

// A gap spans port replacement and pane reattachment. No key data survives the write.
const interrupted = new Map<string, { gap: number; until: number }>()
let gap = 0
const untilInputReturns: (() => void)[] = []
const LINE_IDLE_MS = 700

// The backend run that last answered a start or attach for each terminal, a new object per answer.
const attachedRuns = new Map<string, { run: string }>()
const stoppingIds = new Set<string>()

function isAttached(id: string): boolean {
  const run = attachedRuns.get(id)?.run
  return portOpen && run !== undefined && run === backendRun()
}

// Terminals whose service numbers input. All others keep the counts and line guard below.
const journals = new PtyInputJournals(isAttached, (id) =>
  loseInput(id, false, isAttached(id) ? Date.now() + LINE_IDLE_MS : Infinity)
)

function endsLine(data: string): boolean {
  return data.endsWith('\r') || data.endsWith('\n') || data.endsWith('\x03')
}

function interruptLine(
  id: string,
  ended: boolean,
  until = ended ? 0 : Date.now() + LINE_IDLE_MS
): boolean {
  const line = interrupted.get(id)
  const first = line?.gap !== gap
  if (line) {
    line.gap = gap
    line.until = line.until === Infinity ? Infinity : until
  } else {
    interrupted.set(id, { gap, until })
  }
  return first
}

/** Runs after each event that can attach a terminal: an answer, a port opening, a line changing its id. */
function resumeInput(id: string): void {
  if (!isAttached(id)) {
    return
  }
  const line = interrupted.get(id)
  if (line?.until === Infinity) {
    line.until = Date.now() + LINE_IDLE_MS
  }
  journals.open(id)
}

function bindInterruptedLine(previous: string, id: string): void {
  const line = interrupted.get(previous)
  if (line && previous !== id) {
    interrupted.delete(previous)
    if (interrupted.get(id)?.until !== Infinity) {
      interrupted.set(id, line)
    }
    resumeInput(id)
  }
}

function isLineMarked(id: string): boolean {
  const line = interrupted.get(id)
  return !!line && Date.now() < line.until
}

function loseInput(id: string, ended: boolean, until?: number): void {
  if (interruptLine(id, ended, until)) {
    droppedReconnectInputPtyIds.add(id)
    reportDropped()
  }
}

function refuseInterruptedInput(id: string, data: string): boolean {
  if (interrupted.get(id)?.until === Infinity) {
    return true
  }
  if (!portOpen && !journals.has(id)) {
    loseInput(id, endsLine(data))
    return true
  }
  return refuseLineSuffix(id, data)
}

function refuseLineSuffix(id: string, data: string): boolean {
  const line = interrupted.get(id)
  if (!line) {
    return false
  }
  if (line.until === Infinity) {
    return true
  }
  if (!portOpen || (!journals.has(id) && data === '\x1b')) {
    return false
  }
  if (data === '\x03' || Date.now() >= line.until) {
    interrupted.delete(id)
    return false
  }
  loseInput(id, !journals.has(id) && endsLine(data))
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

function hasPtyId(payload: unknown): payload is { id: string } {
  return (
    !!payload && typeof payload === 'object' && 'id' in payload && typeof payload.id === 'string'
  )
}

function forgetTerminal(id: string): void {
  attachedRuns.delete(id)
  interrupted.delete(id)
  journals.ended(id)
}

function forgetInput(id: string): void {
  progress.delete(id)
  droppedReconnectInputPtyIds.delete(id)
  forgetTerminal(id)
}

/** An exit missed while the port was closed is not announced again, so a stop's answer counts as one. */
export async function endInput<T extends void | false | PtyFencedTerminationOutcome>(
  id: string,
  stopping: Promise<T>
): Promise<T> {
  const held = attachedRuns.get(id)
  stoppingIds.add(id)
  const answer = await stopping.finally(() => stoppingIds.delete(id))
  if (answer !== false && answer?.outcome !== 'refused' && attachedRuns.get(id) === held) {
    forgetInput(id)
  }
  return answer
}

/** A backend that was here this long without taking a terminal has no pane for it. */
function forgetUnclaimedTerminals(): void {
  if (Date.now() - portOpenedAt < WAIT_LIMIT_MS) {
    return
  }
  for (const [id, { run }] of attachedRuns) {
    if (run !== backendRun() && !journals.isWaiting(id)) {
      attachedRuns.delete(id)
      journals.ended(id)
    }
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
      const wasOpen = portOpen
      if (wasOpen) {
        gap++
      }
      portOpen = false
      for (const [id, line] of interrupted) {
        if (Date.now() >= line.until) {
          interrupted.delete(id)
        } else if (journals.has(id)) {
          line.until = Infinity
        }
      }
      for (const [id, state] of progress) {
        if (interruptLine(id, state.endsLine)) {
          droppedReconnectInputPtyIds.add(id)
        }
      }
      progress.clear()
      if (wasOpen) {
        forgetUnclaimedTerminals()
        journals.connectionLost()
      }
      reportDropped()
    }
  })
  onStream('pty:exit', (payload) => {
    if (hasPtyId(payload)) {
      if (!stoppingIds.has(payload.id)) {
        journals.dropWaiting(payload.id)
      }
      forgetInput(payload.id)
    }
  })
  onStream('pty:detached', (payload) => {
    if (hasPtyId(payload)) {
      forgetTerminal(payload.id)
    }
  })
  ipcRenderer.on(
    'runtime:terminalDriverChanged',
    (_event, change: { ptyId: string; driver?: { kind?: string } }) => {
      if (change?.driver?.kind === 'mobile') {
        journals.dropWaiting(change.ptyId)
      }
    }
  )
  globalThis.addEventListener?.('pagehide', () => {
    // A pause outside an attached terminal has no attach that would end it on the next page.
    const paused = [...interrupted].filter(
      ([id, line]) => line.until === Infinity || (attachedRuns.has(id) && isLineMarked(id))
    )
    journals.rememberAtReload(paused.map(([id]) => id))
  })
  for (const id of PtyInputJournals.takeLostAtReload()) {
    interrupted.set(id, { gap, until: Infinity })
    droppedReconnectInputPtyIds.add(id)
  }
  onStream('pty:inputSettled', (payload) => {
    if (!hasPtyId(payload)) {
      return
    }
    if (isInputAck(payload)) {
      journals.acknowledge(payload.id, payload)
      return
    }
    if (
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
    portOpenedAt = Date.now()
    if (dispatcherReadySent) {
      sendStream({ t: 'pty', c: 'pty:rendererDispatcherReady' })
    }
    for (const id of attachedRuns.keys()) {
      resumeInput(id)
    }
    reportDropped()
    untilInputReturns.splice(0).forEach((run) => run())
  })
}

/** Takes from a start or attach reply which backend run has the terminal, and the shell to number input for. */
export async function learnInputShell<T>(pending: Promise<T>, replacedId?: string): Promise<T> {
  const reply = await pending
  const attached = reply && typeof reply === 'object' && 'terminal' in reply
  const terminal = attached ? reply.terminal : reply
  if (
    hasPtyId(terminal) &&
    'backendRun' in terminal &&
    typeof terminal.backendRun === 'string' &&
    (!portOpen || terminal.backendRun === backendRun())
  ) {
    const shell = 'inputShell' in terminal ? terminal.inputShell : undefined
    if (replacedId && replacedId !== terminal.id) {
      forgetInput(replacedId)
    }
    attachedRuns.set(terminal.id, { run: terminal.backendRun })
    journals.learn(terminal.id, typeof shell === 'string' ? shell : undefined)
    resumeInput(terminal.id)
  }
  return reply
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
  } else if (journals.has(payload.id)) {
    if (!refuseInterruptedInput(payload.id, payload.data)) {
      journals.write(payload.id, payload.data)
    }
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
  if (
    (options?.requireWriteSettlement || options?.requireStartupDialog) &&
    (journals.isWaiting(id) || isLineMarked(id))
  ) {
    return false
  }
  const request = { ...payload, requireWriteSettlement: 'typing' }
  // Verified controls and chat sends own their failure UI.
  if (options?.requireWriteSettlement) {
    return portOpen ? invokePty<boolean>('pty:writeAccepted', request) : false
  }
  if (journals.has(id) && !options?.requireStartupDialog) {
    return !refuseInterruptedInput(id, data) && journals.writeAccepted(id, data)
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

function onDeliveryReset(listener: (restarted: boolean) => void): () => void {
  return onPortOpen((replacement, restarted) => {
    if (replacement) {
      listener(restarted)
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
    | 'keepsInput'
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
      keepsInput: (id) => journals.has(id),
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
