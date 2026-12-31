import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { BRACKETED_PASTE_START } from '#shared/terminal/input/terminal-bracketed-paste-text'
import { iterateTerminalInputChunks } from '#shared/terminal/input/terminal-input'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { getRemoteRuntimeTerminalHandle } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { writePtyOrHoldDuringRelease } from '@/runtime/window-ownership/pty-ownership-release-hold'
import type {
  AcceptedInputOptions,
  PtyPreconnectInputEntry
} from '../../pty-transport/input/pty-preconnect-input-buffer'
import type { PtyCallbacks, PtyTransport } from '../../pty-transport/pty-transport-types'
import {
  cutHeld,
  QUEUE_CLEARING_KEYS,
  settleDropped,
  takeWrite,
  toWritable,
  type HeldInput
} from './early-paste-held-input'
import { createStartingShell, type StartingShellDeps } from './early-paste-starting-shell'
import {
  TERMINAL_PASTE_OPERATION_TIMEOUT_MS,
  TERMINAL_REMOTE_PASTE_OPERATION_TIMEOUT_MS
} from './terminal-paste-limits'
import { runTerminalPasteOperationWithTimeout } from './terminal-paste-operation-timeout'

export type EarlyPasteQueue = {
  /** False when the paste must take its usual path now. */
  hold: (text: string, options: { opens: boolean; forceMarkers: boolean }) => boolean
  /** Until a call with `isNew`, the shell counts as already running and opens no queue. */
  shellStarted: (ptyId: string | null, isNew: boolean | undefined) => void
  shellExited: () => void
}

type EarlyPasteDeps = StartingShellDeps & {
  isWindowsHost: () => boolean
  /** The pane's own input checks, which held input would skip. */
  dropsPaste: (text: string) => boolean
  onRefused: () => void
  /** Held input was dropped: the pane did not get the terminal it was made for. */
  onReplaced: () => void
  /** The host slept this terminal, so the one it wakes into may take its input. */
  followsWake: (handle: string) => boolean
  /** Asked once at the bind, for input held before it: false when startup work appeared meanwhile. */
  releasePreconnectInput: () => boolean
  /** Keeps input for the pane's next mount. False when it has no room. */
  keepForNextMount?: (input: PtyPreconnectInputEntry) => boolean
  /** What the pane's last mount handed over. */
  fromLastMount?: readonly PtyPreconnectInputEntry[]
}

/** Ids of one remote terminal can differ in form, its handle does not. */
const terminalOf = (ptyId: string): string => getRemoteRuntimeTerminalHandle(ptyId) ?? ptyId

/** The terminal held input was made for: a remote host can bind another one than the pane asked for. */
function createInputOwner(inner: PtyTransport, followsWake: EarlyPasteDeps['followsWake']) {
  let asked: string | null = null
  /** Null when any terminal the transport binds may take the input. */
  let owner: string | null = null
  return {
    ask(ptyId = ''): void {
      asked = getRemoteRuntimeTerminalHandle(ptyId)
      owner ??= asked
    },
    claim(ptyId: string | null): void {
      owner = ptyId ? terminalOf(ptyId) : asked
    },
    isReplaced(): boolean {
      const ptyId = inner.getPtyId()
      return Boolean(owner && ptyId && terminalOf(ptyId) !== owner && !followsWake(owner))
    },
    /** Before the bind the transport can keep no input: what starts next is another shell. */
    isUnkept: (): boolean => !owner && !inner.getPtyId() && !inner.isHoldingInput?.()
  }
}

/** A pane that is not connected waits only if its transport would deliver input later. */
function isAttaching(inner: PtyTransport, holding: boolean, painted?: boolean): boolean {
  return painted !== true && (inner.isConnected() ? painted === false : holding)
}

/** True while the pane attaches, or while its shell has not said how it takes a line break. */
function mustWait(
  inner: PtyTransport,
  shell: ReturnType<typeof createStartingShell>,
  needsShell: boolean
): boolean {
  const bound = inner.getPtyId() !== null
  const holding = inner.isHoldingInput?.() === true
  return (
    (bound && isAttaching(inner, holding, shell.painted)) ||
    (needsShell && !shell.ready && !shell.pasteMode() && (bound ? shell.fresh : holding))
  )
}

/** Sends one chunk at a time and waits for its ack, as long as a paste at a ready prompt would. */
function createChunkSender(inner: PtyTransport) {
  let current = new AbortController()
  return {
    async send(data: string): Promise<boolean> {
      const chunk = new AbortController()
      current = chunk
      const sent = inner.sendInputAccepted
        ? inner.sendInputAccepted(data, 'driving', { signal: chunk.signal })
        : inner.sendInput(data, 'driving')
      const result = await runTerminalPasteOperationWithTimeout(
        () => sent,
        isRemoteRuntimePtyId(inner.getPtyId())
          ? TERMINAL_REMOTE_PASTE_OPERATION_TIMEOUT_MS
          : TERMINAL_PASTE_OPERATION_TIMEOUT_MS
      )
      const wasCut = chunk.signal.aborted
      if (result.timedOut) {
        chunk.abort()
      }
      return wasCut || (!result.timedOut && result.value)
    },
    /** Withdraws the chunk but still waits for its answer, so the end marker cannot overtake it. */
    cut: (): void => current.abort()
  }
}

/** The local transport drops its queued writes on detach, so go past that queue. */
function writeBeforeDetach(inner: PtyTransport, held: HeldInput[], markers: boolean): void {
  const ptyId = inner.getPtyId()
  for (const entry of held) {
    const { data, chunks, acknowledged } = toWritable(entry, markers)
    let accepted = true
    for (const chunk of chunks ?? iterateTerminalInputChunks(data)) {
      if (ptyId && !isRemoteRuntimePtyId(ptyId)) {
        writePtyOrHoldDuringRelease(ptyId, chunk, 'driving')
      } else {
        accepted = inner.sendInput(chunk, 'driving') && accepted
      }
    }
    acknowledged?.settle(accepted)
  }
}

/** All or nothing: the start of a paste without its end would be another command. */
function handToNextMount(inner: PtyTransport, held: HeldInput[], deps: EarlyPasteDeps): void {
  const { keepForNextMount } = deps
  if (!keepForNextMount || inner.getPtyId() !== null) {
    return
  }
  const isKept = held.every(
    ({ data, paste, chunks }) =>
      !chunks && keepForNextMount({ data, kind: 'ordinary', inputKind: 'driving', paste })
  )
  if (!isKept) {
    inner.discardPreconnectInput?.()
    deps.onReplaced()
  }
}

function createInputQueue(inner: PtyTransport, deps: EarlyPasteDeps) {
  let held: HeldInput[] = []
  const owner = createInputOwner(inner, deps.followsWake)
  let sending = false
  let heldBeforeBind = false
  const chunks = createChunkSender(inner)
  let attachCount = 0
  let connecting: Promise<unknown> = Promise.resolve()
  const isOpen = (): boolean => sending || held.length > 0
  const release = (markers: boolean): void => {
    shell.ready = true
    held.splice(0, held.length, ...held.map((input) => toWritable(input, markers)))
    shell.stopWaiting()
    void flush()
  }
  // Once another window has the terminal, main ignores what this one writes.
  const handOver = (): void => {
    dropIfLost()
    writeBeforeDetach(inner, takeHeld(), shell.pasteMode())
  }
  const shell = createStartingShell({ ...deps, onReleased: handOver }, release)

  const takeHeld = (): HeldInput[] => {
    const taken = held
    held = []
    sending = false
    heldBeforeBind = false
    shell.stopWaiting()
    shell.stopWatchingRelease()
    return taken
  }
  const dropHeld = (): number => {
    const dropped = takeHeld()
    settleDropped(dropped)
    return dropped.length
  }
  const dropIf = (lost: boolean): void => {
    if (lost && dropHeld() > 0) {
      deps.onReplaced()
    }
  }
  const dropIfLost = (): void => {
    const justBound = heldBeforeBind && inner.getPtyId() !== null
    heldBeforeBind &&= !justBound
    dropIf(owner.isReplaced() || (justBound && !deps.releasePreconnectInput()))
  }
  const sendWhole = ({ data, acknowledged }: HeldInput): boolean => {
    if (!acknowledged || !inner.sendInputAccepted) {
      return inner.sendInput(data, 'driving')
    }
    // Its caller handles a refusal, as at a ready prompt.
    acknowledged.settle(inner.sendInputAccepted(data, 'driving', acknowledged.options))
    return true
  }
  /** Stops at a refused write: the rest stays in order for the next attach, key or detach. */
  const flush = async (): Promise<void> => {
    if (shell.waiting || sending) {
      return
    }
    dropIfLost()
    const batch = held
    sending = batch.length > 0
    let accepted = true
    while (accepted && batch === held && batch.length > 0) {
      const input = takeWrite(batch)
      if (!input) {
        break
      }
      accepted = input.isChunk ? await chunks.send(input.data) : sendWhole(input)
      if (!accepted && !input.isChunk) {
        batch.unshift(input)
      }
      // A remote pane can get another terminal while a chunk is on its way.
      dropIfLost()
      if (!accepted && input.isChunk && batch === held) {
        // As at a ready prompt, it ends the paste: it may be written, or too old for the transport.
        batch[0].isUnclosed &&= input.data !== BRACKETED_PASTE_START
        cutHeld(batch)
        deps.onReplaced()
        deps.onRefused()
        accepted = true
      }
      if (input.isChunk) {
        // An SSH pane takes a chunk without an answer, so nothing else would let the window breathe.
        await yieldToEventLoop()
      }
    }
    if (batch === held) {
      sending = false
      if (accepted) {
        shell.stopWatchingRelease()
      } else {
        // With no terminal it is lost: kept, it would run late in the next one.
        dropIf(!inner.isConnected() && !inner.isHoldingInput?.())
        deps.onRefused()
      }
    }
  }
  const push = (input: HeldInput): void => {
    heldBeforeBind ||= inner.getPtyId() === null
    held.push(shell.waiting ? input : toWritable(input, shell.pasteMode()))
    void flush()
  }
  /** False when the input must go out now. */
  const holdTyped = (
    data: string,
    inputKind: TerminalInputKind,
    acknowledged?: HeldInput['acknowledged']
  ): boolean => {
    if (inputKind !== 'driving') {
      return false
    }
    if (isOpen()) {
      dropIfLost()
    }
    if (isOpen() && QUEUE_CLEARING_KEYS.has(data)) {
      shell.stopWaiting()
      cutHeld(held)
      chunks.cut()
    }
    if (!isOpen()) {
      shell.noteTyped(data)
      return false
    }
    push({ data, acknowledged })
    return true
  }
  const sendAccepted = (
    data: string,
    inputKind: TerminalInputKind,
    options?: AcceptedInputOptions
  ): Promise<boolean> => {
    const signal = options?.signal
    if (!isOpen() || inputKind !== 'driving') {
      holdTyped(data, inputKind)
      return inner.sendInputAccepted?.(data, inputKind, options) ?? Promise.resolve(false)
    }
    if (signal?.aborted) {
      return Promise.resolve(false)
    }
    return new Promise((resolve) => {
      const giveUp = (): void => {
        const index = held.findIndex(({ acknowledged }) => acknowledged === request)
        if (index !== -1) {
          held.splice(index, 1)
          resolve(false)
        }
      }
      const request: HeldInput['acknowledged'] = {
        options,
        settle(accepted) {
          signal?.removeEventListener('abort', giveUp)
          resolve(accepted)
        }
      }
      signal?.addEventListener('abort', giveUp, { once: true })
      if (!holdTyped(data, inputKind, request)) {
        request.settle(inner.sendInputAccepted?.(data, inputKind, options) ?? false)
      }
    })
  }
  /** The restored screen shows the paste mode of a shell that gives no new signal. */
  const releaseWhenAttached = async (): Promise<void> => {
    dropIfLost()
    const attach = ++attachCount
    await connecting
    // The caller reports a fresh shell right after its connect settles.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await deps.whenOutputParsed()
    if (attach !== attachCount || !inner.isConnected()) {
      return
    }
    shell.painted = true
    shell.noteState()
    if (!shell.waiting) {
      void flush()
    } else if (
      // An old terminal can run a program that never says anything.
      shell.fresh &&
      !shell.ready &&
      !shell.pasteMode() &&
      held.some(({ paste }) => paste?.needsShell)
    ) {
      shell.armLimit()
    } else {
      release(shell.pasteMode())
    }
  }
  const observed = (callbacks: PtyCallbacks): PtyCallbacks =>
    shell.observed(callbacks, releaseWhenAttached)
  const reset = (): void => {
    dropHeld()
    deps.takeStartedOnServer()
    shell.forget()
  }

  const earlyPaste: EarlyPasteQueue = {
    hold(text, { opens, forceMarkers }) {
      dropIfLost()
      const needsShell = /[\r\n]/.test(text) && !forceMarkers
      const opening = !isOpen()
      const ptyId = inner.getPtyId()
      if (opening) {
        shell.noteState()
        // cmd.exe never says it is ready, so a paste at its prompt would wait for nothing.
        if (!opens || !mustWait(inner, shell, needsShell) || deps.isWindowsHost()) {
          return false
        }
      }
      if (deps.dropsPaste(text)) {
        return true
      }
      if (opening) {
        owner.claim(ptyId)
        shell.waiting = true
        shell.watchTerminal(ptyId)
        shell.armLimit()
      }
      push({ data: text, paste: { forceMarkers, needsShell } })
      return true
    },
    shellStarted(ptyId, isNew) {
      if (!ptyId || !isNew) {
        return
      }
      shell.fresh = true
      if (shell.ready) {
        return
      }
      if (shell.waiting) {
        shell.watchTerminal(ptyId)
      }
      shell.armLimit()
    },
    shellExited: reset
  }

  if (deps.fromLastMount?.length) {
    held = deps.fromLastMount.map(({ data, paste }) => ({ data, paste }))
    heldBeforeBind = true
    shell.waiting = true
    shell.armLimit()
  }

  return {
    earlyPaste,
    shell,
    owner,
    isOpen,
    observed,
    holdTyped,
    sendAccepted,
    takeHeld,
    dropHeld,
    dropIfLost,
    handOver,
    reset,
    async settleConnect<T>(connected: Promise<T>): Promise<T> {
      dropIf(owner.isUnkept())
      connecting = connected.catch(() => {})
      return connected.finally(() => {
        dropIf(owner.isUnkept())
        dropIfLost()
      })
    }
  }
}

/** Queues a paste made before the shell says if it supports paste markers, and all input after it. */
export function withEarlyPasteQueue(inner: PtyTransport, deps: EarlyPasteDeps): PtyTransport {
  const queue = createInputQueue(inner, deps)
  const { shell, owner, isOpen, observed, holdTyped, sendAccepted, dropHeld, reset } = queue
  return {
    ...inner,
    earlyPaste: queue.earlyPaste,
    async connect(options) {
      shell.forget()
      owner.ask(options.sessionId)
      const callbacks = observed(options.callbacks)
      const result = await queue.settleConnect(
        Promise.resolve(inner.connect({ ...options, callbacks }))
      )
      if (typeof result === 'object') {
        shell.observe(`${result.snapshotPrefixAnsi ?? ''}${result.snapshot ?? ''}`)
      }
      return result
    },
    attach(options) {
      owner.ask(options.existingPtyId)
      inner.attach({ ...options, callbacks: observed(options.callbacks) })
      queue.dropIfLost()
    },
    sendInput: (data, inputKind) => holdTyped(data, inputKind) || inner.sendInput(data, inputKind),
    ...(inner.sendInputAccepted
      ? {
          sendInputAccepted: sendAccepted
        }
      : {}),
    ...(inner.sendInputBatchAccepted
      ? {
          sendInputBatchAccepted: async (chunks, inputKind, options) =>
            isOpen() && inputKind === 'driving'
              ? (
                  await Promise.all(chunks.map((data) => sendAccepted(data, inputKind, options)))
                ).every(Boolean)
              : (inner.sendInputBatchAccepted?.(chunks, inputKind, options) ?? false)
        }
      : {}),
    ...(inner.setOutputPaused
      ? {
          // A paused server sends no output, so the signal would never arrive.
          setOutputPaused: (paused, relayReplayNeeded) =>
            inner.setOutputPaused?.(paused && !isOpen(), relayReplayNeeded) ?? false
        }
      : {}),
    isHoldingInput: () => isOpen() || inner.isHoldingInput?.() === true,
    hasUndeliveredInput: () => isOpen() || inner.hasUndeliveredInput?.() === true,
    discardPreconnectInput() {
      dropHeld()
      inner.discardPreconnectInput?.()
    },
    abandonPreconnectInput() {
      dropHeld()
      inner.abandonPreconnectInput?.()
    },
    disconnect() {
      reset()
      inner.disconnect()
    },
    detach(options) {
      queue.handOver()
      reset()
      inner.detach?.(options)
    },
    destroy(options) {
      const held = queue.takeHeld()
      handToNextMount(inner, held, deps)
      settleDropped(held)
      reset()
      return inner.destroy?.(options)
    }
  }
}
