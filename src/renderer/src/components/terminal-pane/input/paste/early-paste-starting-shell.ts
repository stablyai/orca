import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { isOwnershipReleaseHeld } from '@/runtime/window-ownership/pty-ownership-release-hold'
import { subscribeToPtyData } from '../../pty-transport/delivery/pty-data-sidecar-subscriptions'
import type { PtyCallbacks } from '../../pty-transport/pty-transport-types'

/** After this, held input goes out as it would have without the queue. */
const EARLY_PASTE_LIMIT_MS = 10_000
// Paste mode can come just after the text: a split prompt write, or a TUI's first frame.
const PROMPT_SETTLE_MS = 200
const PASTE_MODE_ON = '\x1b[?2004h'
const PASTE_MODE_OFF = '\x1b[?2004l'

export type StartingShellDeps = {
  terminal: {
    modes: { bracketedPasteMode: boolean }
    buffer: { active: { cursorX: number } }
  }
  takeStartedOnServer: () => boolean
  whenOutputParsed: () => Promise<unknown>
}

/** `onReleased`: the pane's window is giving the terminal to another one. */
type ShellDeps = StartingShellDeps & { onReleased: () => void }

type StartingShellState = {
  fresh: boolean
  ready: boolean
  /** True while input is held until this shell is ready. */
  waiting: boolean
  /** False while an attach paints the screen, undefined before it. */
  painted?: boolean
}

/** Tells when a starting shell can take a paste, from its output and its cursor line. */
export function createStartingShell(deps: ShellDeps, onReady: (markers: boolean) => void) {
  /** A visible pane sees its output twice while watched, so each source has its own tail. */
  const tails = { pane: '', watch: '' }
  /** The tty echoes keys typed before the prompt, which moves the cursor too. */
  let typedColumns = 0
  let limitTimer: ReturnType<typeof setTimeout> | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let stopWatchingOutput: (() => void) | undefined
  let stopRelease: (() => void) | undefined
  const pasteMode = (): boolean => deps.terminal.modes.bracketedPasteMode
  // shortcut: any text counts, so a paste at "loading..." or a theme's early prompt goes out unmarked.
  const isPromptVisible = (): boolean =>
    shell.painted === true && deps.terminal.buffer.active.cursorX > typedColumns

  const initial: StartingShellState = { fresh: false, ready: false, waiting: false }
  const shell = {
    ...initial,
    pasteMode,
    noteState(): void {
      if (!shell.fresh && deps.takeStartedOnServer()) {
        shell.fresh = true
        shell.armLimit()
      }
      shell.ready ||= isPromptVisible()
    },
    noteStarted(ptyId: string): void {
      shell.fresh = true
      if (shell.ready) {
        return
      }
      if (shell.waiting) {
        shell.watchTerminal(ptyId)
      }
      shell.armLimit()
    },
    noteTyped(data: string): void {
      if (shell.ready) {
        return
      }
      shell.ready ||= isPromptVisible()
      typedColumns = /[\r\n]/.test(data) ? 0 : typedColumns + data.length
    },
    observe(data: string, source: keyof typeof tails = 'pane'): void {
      if (shell.ready) {
        return
      }
      const output = tails[source] + data
      tails[source] = output.slice(1 - PASTE_MODE_ON.length)
      // Off last means the shell runs a command, such as an agent that turns paste mode on itself.
      // A pane that attached to a running shell can stay here, and `includes` is much cheaper on its output.
      if (
        output.includes(PASTE_MODE_ON) &&
        output.lastIndexOf(PASTE_MODE_ON) > output.lastIndexOf(PASTE_MODE_OFF)
      ) {
        onReady(true)
      }
    },
    armLimit(): void {
      clearTimeout(limitTimer)
      limitTimer = setTimeout(() => onReady(pasteMode()), EARLY_PASTE_LIMIT_MS)
    },
    /** dash, ksh and tcsh say nothing at their prompt: text before the cursor stands in for it. */
    async watchForPrompt(): Promise<void> {
      await deps.whenOutputParsed()
      if (shell.waiting && isPromptVisible()) {
        settleTimer ??= setTimeout(() => {
          settleTimer = undefined
          if (isPromptVisible()) {
            onReady(pasteMode())
          }
        }, PROMPT_SETTLE_MS)
      }
    },
    observed: (callbacks: PtyCallbacks, onAttached: () => Promise<void>): PtyCallbacks => ({
      ...callbacks,
      onData: (data, meta) => {
        shell.observe(data)
        callbacks.onData?.(data, meta)
        if (shell.waiting) {
          void shell.watchForPrompt()
        }
      },
      onReplayData: (data, meta) => {
        shell.observe(data)
        callbacks.onReplayData?.(data, meta)
        if (shell.waiting) {
          void shell.watchForPrompt()
        }
      },
      onConnect: () => {
        callbacks.onConnect?.()
        shell.painted = false
        void onAttached()
      }
    }),
    /** For the time input is held: main sends a hidden pane no output, so it would miss the signal. */
    watchTerminal(ptyId: string | null): void {
      stopWatchingOutput?.()
      shell.stopWatchingRelease()
      stopWatchingOutput = undefined
      tails.watch = ''
      if (ptyId && !isRemoteRuntimePtyId(ptyId)) {
        stopWatchingOutput = subscribeToPtyData(ptyId, (data) => shell.observe(data, 'watch'))
        stopRelease = window.api.ownership?.onRelease(
          () => isOwnershipReleaseHeld(ptyId) && deps.onReleased()
        )
      }
    },
    /** Later than the output: a large paste can still be going out when the window lets go. */
    stopWatchingRelease(): void {
      stopRelease?.()
      stopRelease = undefined
    },
    stopWaiting(): void {
      clearTimeout(limitTimer)
      clearTimeout(settleTimer)
      settleTimer = undefined
      stopWatchingOutput?.()
      stopWatchingOutput = undefined
      shell.waiting = false
    },
    forget(): void {
      shell.fresh = shell.ready = false
      tails.pane = tails.watch = ''
      typedColumns = 0
      shell.painted = undefined
    }
  }
  return shell
}
