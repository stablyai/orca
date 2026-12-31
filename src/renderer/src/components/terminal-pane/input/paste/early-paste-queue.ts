import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import {
  isTerminalInputTooLarge,
  iterateTerminalInputChunks
} from '#shared/terminal/input/terminal-input'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import { iterateTerminalPasteChunks } from '#shared/terminal/input/terminal-paste-content-chunks'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { getRemoteRuntimeTerminalHandle } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { writePtyOrHoldDuringRelease } from '@/runtime/window-ownership/pty-ownership-release-hold'
import type { PtyPreconnectInputEntry } from '../../pty-transport/input/pty-preconnect-input-buffer'
import type { PtyCallbacks, PtyTransport } from '../../pty-transport/pty-transport-types'
import { createStartingShell, type StartingShellDeps } from './early-paste-starting-shell'
import {
  TERMINAL_PASTE_CHUNK_MAX_BYTES,
  TERMINAL_PASTE_DIRECT_MAX_BYTES,
  TERMINAL_PASTE_OPERATION_TIMEOUT_MS,
  TERMINAL_REMOTE_PASTE_OPERATION_TIMEOUT_MS
} from './terminal-paste-limits'
import { runTerminalPasteOperationWithTimeout } from './terminal-paste-operation-timeout'

const QUEUE_CLEARING_KEYS = new Set(['\x03', '\x1a', '\x1c'])
const PASTE_MARKERS = new Set([BRACKETED_PASTE_START, BRACKETED_PASTE_END])

type HeldInput = {
  data: string
  paste?: PtyPreconnectInputEntry['paste']
  /** Part of a large paste, sent with backpressure as at a ready prompt. */
  isChunk?: boolean
}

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

function toWrites(input: HeldInput, markers: boolean): HeldInput[] {
  if (!input.paste) {
    return [input]
  }
  const bracketed = markers || input.paste.forceMarkers
  const payload = { plainText: input.data }
  const plan = { payload, bracketed, newlinePolicy: 'terminal-cr' } as const
  const chunks = Array.from(iterateTerminalPasteChunks(plan, TERMINAL_PASTE_CHUNK_MAX_BYTES))
  const whole = chunks.join('')
  return isTerminalInputTooLarge(whole, TERMINAL_PASTE_DIRECT_MAX_BYTES)
    ? // A refused end marker must stay queued, so it is no chunk.
      chunks.map((data) => ({ data, isChunk: data !== BRACKETED_PASTE_END }))
    : [{ data: whole }]
}

/** Cuts the queue in place, so what follows still waits for a chunk being sent. */
function cutHeld(held: HeldInput[]): void {
  // An agent can need two Ctrl+C, so one still waiting here stays.
  const keys = held.filter(({ data }) => QUEUE_CLEARING_KEYS.has(data))
  const marker = held.find(({ data }) => PASTE_MARKERS.has(data))
  // An end marker with no start marker before it closes a paste that is partly sent.
  held.splice(0, held.length, ...(marker?.data === BRACKETED_PASTE_END ? [marker] : []), ...keys)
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

function isAttaching(inner: PtyTransport, holding: boolean, painted?: boolean): boolean {
  return painted === false || (!inner.isConnected() && (!holding || painted === undefined))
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
      const sent = inner.sendInputAccepted?.(data, 'driving', { signal: chunk.signal }) ?? false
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
  for (const input of held.flatMap((entry) => toWrites(entry, markers))) {
    for (const chunk of iterateTerminalInputChunks(input.data)) {
      if (ptyId && !isRemoteRuntimePtyId(ptyId)) {
        writePtyOrHoldDuringRelease(ptyId, chunk, 'driving')
      } else {
        inner.sendInput(chunk, 'driving')
      }
    }
  }
}

/** All or nothing: the start of a paste without its end would be another command. */
function handToNextMount(inner: PtyTransport, held: HeldInput[], deps: EarlyPasteDeps): void {
  const { keepForNextMount } = deps
  if (!keepForNextMount || inner.getPtyId() !== null) {
    return
  }
  const isKept = held.every(({ data, paste }) =>
    keepForNextMount({ data, kind: 'ordinary', inputKind: 'driving', paste })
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
    held.splice(0, held.length, ...held.flatMap((input) => toWrites(input, markers)))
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
    return taken
  }
  const dropIf = (lost: boolean): void => {
    if (lost && takeHeld().length > 0) {
      deps.onReplaced()
    }
  }
  const dropIfLost = (): void => {
    const justBound = heldBeforeBind && inner.getPtyId() !== null
    heldBeforeBind &&= !justBound
    dropIf(owner.isReplaced() || (justBound && !deps.releasePreconnectInput()))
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
      const [input] = batch.splice(0, 1)
      accepted =
        input.isChunk && inner.sendInputAccepted
          ? await chunks.send(input.data)
          : inner.sendInput(input.data, 'driving')
      batch.unshift(...(accepted ? [] : [input]))
      // A remote pane can get another terminal while a chunk is on its way.
      dropIfLost()
      if (!accepted && input.isChunk && batch === held) {
        // As at a ready prompt, it ends the paste: it may be written, or too old for the transport.
        cutHeld(batch)
        deps.onReplaced()
        deps.onRefused()
        accepted = true
      }
    }
    if (batch === held) {
      sending = false
      if (!accepted) {
        // With no terminal it is lost: kept, it would run late in the next one.
        dropIf(!inner.isConnected() && !inner.isHoldingInput?.())
        deps.onRefused()
      }
    }
  }
  const push = (input: HeldInput): void => {
    heldBeforeBind ||= inner.getPtyId() === null
    held.push(...(shell.waiting ? [input] : toWrites(input, shell.pasteMode())))
    void flush()
  }
  /** False when the input must go out now. */
  const holdTyped = (data: string, inputKind: TerminalInputKind): boolean => {
    if (inputKind !== 'driving') {
      return false
    }
    dropIfLost()
    if (isOpen() && QUEUE_CLEARING_KEYS.has(data)) {
      shell.stopWaiting()
      cutHeld(held)
      chunks.cut()
    }
    if (!isOpen()) {
      shell.noteTyped(data)
      return false
    }
    push({ data })
    return true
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
    } else if (!shell.ready && !shell.pasteMode() && held.some(({ paste }) => paste?.needsShell)) {
      shell.armLimit()
    } else {
      release(shell.pasteMode())
    }
  }
  const observed = (callbacks: PtyCallbacks): PtyCallbacks =>
    shell.observed(callbacks, releaseWhenAttached)
  const reset = (): void => {
    takeHeld()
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
        shell.watchHiddenOutput(ptyId)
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
      if (!shell.ready) {
        shell.watchHiddenOutput(ptyId)
        shell.armLimit()
      }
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
    takeHeld,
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
  const { shell, owner, isOpen, observed, holdTyped, takeHeld, reset } = queue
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
          sendInputAccepted: async (data, inputKind, options) =>
            holdTyped(data, inputKind) ||
            (inner.sendInputAccepted?.(data, inputKind, options) ?? false)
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
      takeHeld()
      inner.discardPreconnectInput?.()
    },
    abandonPreconnectInput() {
      takeHeld()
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
      handToNextMount(inner, takeHeld(), deps)
      reset()
      return inner.destroy?.(options)
    }
  }
}
