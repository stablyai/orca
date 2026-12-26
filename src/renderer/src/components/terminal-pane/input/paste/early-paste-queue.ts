import {
  normalizeTerminalPasteLineEndings,
  wrapTerminalBracketedPasteText
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { subscribeToPtyData } from '../../pty-transport/delivery/pty-data-sidecar-subscriptions'
import { PTY_PRECONNECT_INPUT_MAX_CODE_UNITS } from '../../pty-transport/input/pty-preconnect-input-buffer'
import type { PtyCallbacks, PtyTransport } from '../../pty-transport/pty-transport-types'

/** Runs from the moment the queue opens, so a paste made late in a slow startup gets all of it. */
const EARLY_PASTE_LIMIT_MS = 10_000
// zsh and bash print OSC 133;A, then build the prompt (a slow git status, say), then turn paste mode on.
const PASTE_MODE_WAIT_MS = 2_000
const PASTE_MODE_ON = '\x1b[?2004h'
const PASTE_MODE_OFF = '\x1b[?2004l'
const PROMPT_SIGNALS = ['\x1b[?1034h', '\x1b]133;A']
const QUEUE_CLEARING_KEYS = new Set(['\x03', '\x1a', '\x1c'])

type HeldInput = { data: string; paste?: { forceMarkers: boolean; needsShell: boolean } }

export type EarlyPasteQueue = {
  isOpen: () => boolean
  /** Undefined when the paste must go out now, false when the queue has no room for it. */
  hold: (text: string, options: { opens: boolean; forceMarkers: boolean }) => boolean | undefined
  /** Until a call with `isNew`, the shell counts as already running and opens no queue. */
  shellStarted: (ptyId: string | null, isNew: boolean | undefined) => void
  shellExited: () => void
}

type EarlyPasteDeps = {
  terminal: {
    modes: { bracketedPasteMode: boolean }
    buffer: { active: { cursorX: number } }
  }
  isWindowsHost: () => boolean
  takeStartedOnServer: () => boolean
  whenReplayParsed: () => Promise<unknown>
  onNotSent: () => void
}

function encodeHeldInput({ data, paste }: HeldInput, markers: boolean): string {
  if (!paste) {
    return data
  }
  return markers || paste.forceMarkers
    ? wrapTerminalBracketedPasteText(data)
    : normalizeTerminalPasteLineEndings(data)
}

/** False when the queue has no room for it. */
function pushHeldInput(held: HeldInput[], input: HeldInput): boolean {
  const heldLength = held.reduce((total, { data }) => total + data.length, 0)
  const fits = heldLength + input.data.length <= PTY_PRECONNECT_INPUT_MAX_CODE_UNITS
  if (fits) {
    held.push(input)
  }
  return fits
}

/** Reads from a shell's output when it takes a paste, and whether with markers. */
function createShellReadiness(onReady: (markers: boolean) => void) {
  let ready = false
  let outputTail = ''
  let pasteModeTimer: ReturnType<typeof setTimeout> | undefined
  const stopWaiting = (): void => {
    clearTimeout(pasteModeTimer)
    pasteModeTimer = undefined
  }
  const setReady = (): void => {
    ready = true
    stopWaiting()
  }
  const markReady = (markers: boolean): void => {
    setReady()
    onReady(markers)
  }
  return {
    isReady: () => ready,
    /** The prompt is there, its paste mode may still come. */
    isWaitingForPasteMode: () => pasteModeTimer !== undefined,
    setReady,
    forget: () => {
      stopWaiting()
      ready = false
      outputTail = ''
    },
    observe: (data: string) => {
      if (ready) {
        return
      }
      const output = outputTail + data
      outputTail = output.slice(1 - PASTE_MODE_ON.length)
      const offAt = output.lastIndexOf(PASTE_MODE_OFF)
      if (output.lastIndexOf(PASTE_MODE_ON) > offAt) {
        markReady(true)
        return
      }
      if (offAt !== -1) {
        // The shell now runs a command, such as an agent that turns paste mode on itself.
        stopWaiting()
      }
      if (PROMPT_SIGNALS.some((signal) => output.lastIndexOf(signal) > offAt)) {
        pasteModeTimer ??= setTimeout(() => markReady(false), PASTE_MODE_WAIT_MS)
      }
    }
  }
}

/** Queues a paste made before the shell says if it supports paste markers, and all input after it. */
export function withEarlyPasteQueue(inner: PtyTransport, deps: EarlyPasteDeps): PtyTransport {
  const held: HeldInput[] = []
  let fresh = false
  /** The user was told that the next paste goes out as is. */
  let warned = false
  /** Output from before the window attached was painted, without its prompt signals. */
  let restored = false
  /** False while an attach paints the screen, undefined before the first one. */
  let painted: boolean | undefined
  let attachCount = 0
  let limitTimer: ReturnType<typeof setTimeout> | undefined
  let stopWatching: (() => void) | undefined
  let connecting: Promise<unknown> = Promise.resolve()
  const isOpen = (): boolean => held.length > 0

  const takeHeld = (): HeldInput[] => {
    clearTimeout(limitTimer)
    stopWatching?.()
    stopWatching = undefined
    return held.splice(0)
  }
  const flush = (markers: boolean): void => {
    for (const input of takeHeld()) {
      inner.sendInput(encodeHeldInput(input, markers), 'driving')
    }
  }
  const shell = createShellReadiness(flush)
  const giveUp = (): void => {
    if (shell.isWaitingForPasteMode()) {
      limitTimer = setTimeout(giveUp, PASTE_MODE_WAIT_MS)
      return
    }
    takeHeld()
    warned = true
    deps.onNotSent()
  }
  const forgetShell = (): void => {
    shell.forget()
    fresh = warned = restored = false
  }
  const reset = (): void => {
    takeHeld()
    deps.takeStartedOnServer()
    forgetShell()
  }
  /** Main does not pass on a prompt signal sent before the window attached: text before the cursor stands in for it. */
  const noteShellState = (): void => {
    fresh ||= deps.takeStartedOnServer()
    if (restored && deps.terminal.buffer.active.cursorX > 0) {
      shell.setReady()
    }
  }
  /** Undefined when the input must go out now. */
  const holdTyped = (data: string, inputKind: TerminalInputKind): boolean | undefined => {
    if (!isOpen() || inputKind !== 'driving') {
      return undefined
    }
    if (QUEUE_CLEARING_KEYS.has(data)) {
      takeHeld()
      return undefined
    }
    return pushHeldInput(held, { data })
  }
  /** Main sends a hidden pane no output, so it would miss the signal. */
  const watchHiddenOutput = (ptyId: string | null): void => {
    if (ptyId && !isRemoteRuntimePtyId(ptyId)) {
      stopWatching ??= subscribeToPtyData(ptyId, shell.observe)
    }
  }
  /** The restored screen shows the paste mode of a shell that gives no new signal. */
  const flushWhenAttached = async (): Promise<void> => {
    const attach = ++attachCount
    await connecting
    // The caller reports a fresh shell right after its connect settles.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await deps.whenReplayParsed()
    if (attach !== attachCount) {
      return
    }
    painted = true
    noteShellState()
    const waitsForShell =
      !shell.isReady() &&
      !deps.terminal.modes.bracketedPasteMode &&
      held.some(({ paste }) => paste?.needsShell)
    if (isOpen() && !waitsForShell && inner.isConnected()) {
      flush(deps.terminal.modes.bracketedPasteMode)
    }
  }
  const observed = (callbacks: PtyCallbacks): PtyCallbacks => ({
    ...callbacks,
    onData: (data, meta) => {
      shell.observe(data)
      callbacks.onData?.(data, meta)
    },
    onReplayData: (data, meta) => {
      restored = true
      shell.observe(data)
      callbacks.onReplayData?.(data, meta)
    },
    onConnect: () => {
      callbacks.onConnect?.()
      painted = false
      void flushWhenAttached()
    }
  })

  const earlyPaste: EarlyPasteQueue = {
    isOpen,
    hold(text, { opens, forceMarkers }) {
      const needsShell = /[\r\n]/.test(text) && !forceMarkers
      const opening = !isOpen()
      if (opening) {
        noteShellState()
        const ptyId = inner.getPtyId()
        const holding = inner.isHoldingInput?.() === true
        const attaching =
          ptyId !== null &&
          (painted === false || (!inner.isConnected() && (!holding || painted === undefined)))
        const shellUnknown =
          needsShell &&
          !shell.isReady() &&
          !deps.terminal.modes.bracketedPasteMode &&
          (ptyId === null ? holding : fresh)
        // cmd.exe never says it is ready, so a paste at its prompt would be lost.
        if (!opens || warned || !(attaching || shellUnknown) || deps.isWindowsHost()) {
          return undefined
        }
      }
      const fits = pushHeldInput(held, { data: text, paste: { forceMarkers, needsShell } })
      if (opening && fits) {
        watchHiddenOutput(inner.getPtyId())
        clearTimeout(limitTimer)
        limitTimer = setTimeout(giveUp, EARLY_PASTE_LIMIT_MS)
      }
      return fits
    },
    shellStarted(ptyId, isNew) {
      if (!ptyId || !isNew) {
        return
      }
      fresh = true
      if (shell.isReady()) {
        return
      }
      watchHiddenOutput(ptyId)
      if (!isOpen()) {
        clearTimeout(limitTimer)
        limitTimer = setTimeout(takeHeld, EARLY_PASTE_LIMIT_MS)
      }
    },
    shellExited: reset
  }

  return {
    ...inner,
    earlyPaste,
    async connect(options) {
      // A restart can replace the shell without reporting its exit.
      if (painted !== undefined) {
        takeHeld()
      }
      forgetShell()
      const connected = Promise.resolve(
        inner.connect({ ...options, callbacks: observed(options.callbacks) })
      )
      connecting = connected.catch(() => {})
      const result = await connected
      if (typeof result === 'object') {
        restored ||= Boolean(result.snapshot)
        shell.observe(`${result.snapshotPrefixAnsi ?? ''}${result.snapshot ?? ''}`)
      }
      return result
    },
    attach: (options) => inner.attach({ ...options, callbacks: observed(options.callbacks) }),
    sendInput: (data, inputKind) => holdTyped(data, inputKind) ?? inner.sendInput(data, inputKind),
    ...(inner.sendInputAccepted
      ? {
          sendInputAccepted: async (data, inputKind, options) =>
            holdTyped(data, inputKind) ??
            inner.sendInputAccepted?.(data, inputKind, options) ??
            false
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
    disconnect() {
      reset()
      inner.disconnect()
    },
    detach(options) {
      if (isOpen()) {
        deps.onNotSent()
      }
      reset()
      inner.detach?.(options)
    },
    destroy(options) {
      reset()
      return inner.destroy?.(options)
    }
  }
}
