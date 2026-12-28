import {
  SETUP_COMPLETE_MESSAGE,
  SETUP_FAILED_MESSAGE_PREFIX,
  SETUP_WAIT_TIMEOUT_MESSAGE
} from '../../../../../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { stripAnsiEscapeSequences } from '../../../../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type { TerminalOutputPart } from '../../../../../../terminal/output/terminal-output-part'
import {
  waitWatchingForAgentExit,
  type LaunchedAgentReadinessRuntime
} from '../../../../../../terminal/wait/launched-agent-composer-readiness'
import type { WorkerReadinessWaitArgs } from './worker-start-background-readiness'

export type SetupEnd = { at: number; failed: boolean }

/** When a wait-for-setup pane's wrapper printed that Setup ended, watched from the agent's launch so
 *  later agent output can't push the line out of the pane's recent bytes. */
export type SetupEndWatch = {
  ended: () => SetupEnd | null
  /** Called once, when Setup ends (at once if it already has). */
  onEnd: (listener: (end: SetupEnd) => void) => void
  /** Whether the wrapper handed the pane over: Setup failed, or it ended and the agent drew output. */
  handedOff: () => boolean
  /** Called once, at the hand-off (at once if it already happened). */
  onHandOff: (listener: () => void) => () => void
  dispose: () => void
}

const SETUP_END_LINES = [
  { line: SETUP_COMPLETE_MESSAGE, failed: false },
  { line: SETUP_FAILED_MESSAGE_PREFIX, failed: true },
  { line: SETUP_WAIT_TIMEOUT_MESSAGE, failed: true }
] as const
const SETUP_END_CARRY = Math.max(...SETUP_END_LINES.map(({ line }) => line.length)) - 1
// Keeps a split escape sequence whole across reads.
const AGENT_PAINT_CARRY = 4096
// eslint-disable-next-line no-control-regex -- control bytes are exactly what is not visible.
const VISIBLE_CHARACTER_RE = /[^\s\u0000-\u001f\u007f-\u009f]/

export function watchSetupEnd(
  output: Pick<TerminalOutputPart, 'subscribeToTerminalData' | 'readRecentTerminalOutput'>,
  ptyId: string
): SetupEndWatch {
  let end: SetupEnd | null = null
  let handedOff = false
  let listener: ((end: SetupEnd) => void) | undefined
  const handOffListeners = new Set<() => void>()
  let carry = ''
  let afterEnd = ''
  let unsubscribe = (): void => {}
  const handOff = (): void => {
    handedOff = true
    unsubscribe()
    for (const next of handOffListeners) {
      next()
    }
    handOffListeners.clear()
  }
  const scan = (chunk: string): void => {
    if (handedOff) {
      return
    }
    if (!end) {
      const window = carry + chunk
      carry = window.slice(-SETUP_END_CARRY)
      let found: { at: number; line: string; failed: boolean } | null = null
      for (const { line, failed } of SETUP_END_LINES) {
        const at = window.indexOf(line)
        if (at !== -1 && (!found || at < found.at)) {
          found = { at, line, failed }
        }
      }
      if (!found) {
        return
      }
      end = { at: Date.now(), failed: found.failed }
      listener?.(end)
      if (found.failed) {
        handOff()
        return
      }
      chunk = window.slice(found.at + found.line.length)
    }
    // The wrapper's own lines paint too, so only output after its last line is the agent's.
    const painted = afterEnd + chunk
    afterEnd = painted.slice(-AGENT_PAINT_CARRY)
    if (VISIBLE_CHARACTER_RE.test(stripAnsiEscapeSequences(painted))) {
      handOff()
    }
  }
  unsubscribe = output.subscribeToTerminalData(ptyId, scan)
  scan(output.readRecentTerminalOutput(ptyId) ?? '')
  return {
    ended: () => end,
    onEnd: (next) => {
      listener = next
      if (end) {
        next(end)
      }
    },
    handedOff: () => handedOff,
    onHandOff: (next) => {
      if (handedOff) {
        next()
        return () => {}
      }
      handOffListeners.add(next)
      return () => handOffListeners.delete(next)
    },
    dispose: () => {
      listener = undefined
      handOffListeners.clear()
      unsubscribe()
    }
  }
}

/** Holds a wait-for-setup launch's readiness wait until its wrapper hands the pane to the agent, the
 *  pane exits, or `signal` aborts. Until then the wrapper is the pane's only program, and its wait
 *  line and `sleep` loop read as an agent at rest, so a readiness wait begun earlier types the brief
 *  into the wrapper. True when the readiness wait may start (handed off or exited), false on abort;
 *  rejects when the wrapper's command ends before the hand-off. */
export function awaitSetupHandOff(
  runtime: LaunchedAgentReadinessRuntime,
  terminalHandle: string,
  { agent, creation }: Pick<WorkerReadinessWaitArgs, 'agent' | 'creation'>,
  watch: SetupEndWatch,
  signal: AbortSignal
): Promise<boolean> {
  if (watch.handedOff()) {
    return Promise.resolve(true)
  }
  if (signal.aborted) {
    return Promise.resolve(false)
  }
  const hold = (held = signal): Promise<boolean> =>
    holdUntilHandOff(runtime, terminalHandle, watch, held)
  return agent
    ? waitWatchingForAgentExit(runtime, terminalHandle, agent, creation, signal, hold)
    : hold()
}

function holdUntilHandOff(
  runtime: LaunchedAgentReadinessRuntime,
  terminalHandle: string,
  watch: SetupEndWatch,
  signal: AbortSignal
): Promise<boolean> {
  const stop = new AbortController()
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const offHandOff = watch.onHandOff(() => resolve(true))
  stop.signal.addEventListener('abort', offHandOff)
  signal.addEventListener('abort', () => resolve(false), { once: true, signal: stop.signal })
  // An exit is the readiness wait's to report. Why outlivesRenderer: a window closing or reloading
  // must not read as the wrapper handing over; a failed exit wait keeps the hold.
  runtime.parts.input
    .waitForTerminal(terminalHandle, {
      condition: 'exit',
      signal: stop.signal,
      outlivesRenderer: true
    })
    .then(
      (wait) => {
        if (wait.satisfied && wait.condition === 'exit' && wait.status === 'exited') {
          resolve(true)
        }
      },
      () => {}
    )
  return promise.finally(() => stop.abort())
}
