import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  isCodexAppServerRequestError,
  isCodexMethodRefusal
} from '../../app-server/codex-app-server-request-error'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-session'
import type { CodexTerminalStopSupport } from './codex-background-task-tracker'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { resolveCodexSubagentEfforts } from './codex-subagent-effort'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

type CodexTerminalRpc = Pick<CodexAppServerConnection, 'request'>

export type CodexBackgroundTerminal = {
  threadId: string
  processId: string
  /** The command item the terminal runs, when Codex's list names it. */
  itemId?: string
  command?: string
}

// Bound unanswered stops so other session actions can proceed.
const CODEX_BACKGROUND_TERMINAL_TIMEOUT_MS = 10_000
const MAX_LIST_PAGES = 32
const inFlightCommandChecks = new WeakMap<CodexSession, Set<Promise<void>>>()

export function boundedTimeout(timeoutMs: number | undefined): number {
  return Math.min(
    timeoutMs ?? CODEX_BACKGROUND_TERMINAL_TIMEOUT_MS,
    CODEX_BACKGROUND_TERMINAL_TIMEOUT_MS
  )
}

/** Refusals/malformed lists mean unsupported; timeouts and dropped requests leave support unknown. */
async function probeCodexBackgroundTerminals(
  rpc: CodexTerminalRpc,
  threadId: string,
  timeoutMs: number | undefined
): Promise<CodexTerminalStopSupport> {
  try {
    const reply = readRecord(
      await rpc.request(
        'thread/backgroundTerminals/list',
        { threadId, limit: 1 },
        { timeoutMs: boundedTimeout(timeoutMs) }
      )
    )
    return Array.isArray(reply.data) ? 'supported' : 'unsupported'
  } catch (error) {
    return isCodexMethodRefusal(error) ? 'unsupported' : 'unknown'
  }
}

// Thread unloading ends terminals; losing the connection proves no process exit.
function terminalsAreGone(error: unknown): boolean {
  return (
    isCodexAppServerRequestError(error) &&
    error.code === -32600 &&
    error.message.includes('failed: thread not found')
  )
}

async function readBackgroundTerminals(
  rpc: CodexTerminalRpc,
  threadId: string,
  timeoutMs: number
): Promise<CodexBackgroundTerminal[]> {
  const terminals: CodexBackgroundTerminal[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const reply = readRecord(
      await rpc.request(
        'thread/backgroundTerminals/list',
        { threadId, ...(cursor === null ? {} : { cursor }) },
        { timeoutMs }
      )
    )
    // A partial list would read as proof that the terminals it leaves out have ended.
    if (!Array.isArray(reply.data)) {
      throw new Error('codex app-server answered without a background terminal list')
    }
    for (const terminal of reply.data) {
      const { processId, itemId, command } = readRecord(terminal)
      if (typeof processId !== 'string') {
        throw new Error('codex app-server listed a background terminal without its process')
      }
      terminals.push({
        threadId,
        processId,
        ...(typeof itemId === 'string' ? { itemId } : {}),
        ...(typeof command === 'string' ? { command } : {})
      })
    }
    const next = reply.nextCursor ?? null
    if (next === null) {
      return terminals
    }
    if (typeof next !== 'string') {
      throw new Error('codex app-server sent an unreadable background terminal cursor')
    }
    cursor = next
  }
  throw new Error('codex app-server listed more background terminals than Orca reads')
}

async function stillRunning(
  rpc: CodexTerminalRpc,
  threadId: string,
  timeoutMs: number
): Promise<Set<string>> {
  const terminals = await readBackgroundTerminals(rpc, threadId, timeoutMs)
  return new Set(terminals.map(({ processId }) => processId))
}

/** Every background terminal a thread still runs; none once the thread is unloaded (which ends
 *  them); null when this Codex can't list them. Other failures throw. */
export async function listCodexThreadBackgroundTerminals(
  rpc: CodexTerminalRpc,
  threadId: string,
  timeoutMs: number | undefined
): Promise<CodexBackgroundTerminal[] | null> {
  try {
    return await readBackgroundTerminals(rpc, threadId, boundedTimeout(timeoutMs))
  } catch (error) {
    if (terminalsAreGone(error)) {
      return []
    }
    if (isCodexMethodRefusal(error)) {
      return null
    }
    throw error
  }
}

/** Confirm termination against each thread's list; request failures throw unless a survivor is confirmed. */
export async function terminateCodexBackgroundTerminals(
  rpc: CodexTerminalRpc,
  terminals: readonly CodexBackgroundTerminal[],
  options: { timeoutMs: number | undefined; isCurrent: () => boolean }
): Promise<{ stopped: number; survived: boolean }> {
  const timeoutMs = boundedTimeout(options.timeoutMs)
  let failure: { error: unknown } | undefined
  // An app-server that is not answering would make every later request wait out its own deadline.
  const fail = (error: unknown): boolean => {
    failure ??= { error }
    return error instanceof CodexAppServerTimeoutError
  }
  const unconfirmed = new Map<string, Set<string>>()
  let stopped = 0
  let survived = false
  let timedOut = false
  for (const { threadId, processId } of terminals) {
    if (timedOut || !options.isCurrent()) {
      break
    }
    try {
      await rpc.request(
        'thread/backgroundTerminals/terminate',
        { threadId, processId },
        { timeoutMs }
      )
      // Confirm via the list even if terminated is false; Codex may no longer hold the process.
      unconfirmed.set(threadId, (unconfirmed.get(threadId) ?? new Set()).add(processId))
    } catch (error) {
      if (terminalsAreGone(error)) {
        stopped += 1
      } else {
        timedOut = fail(error)
      }
    }
  }
  for (const [threadId, processIds] of unconfirmed) {
    if (timedOut) {
      break
    }
    try {
      const running = await stillRunning(rpc, threadId, timeoutMs)
      for (const processId of processIds) {
        if (running.has(processId)) {
          survived = true
        } else {
          stopped += 1
        }
      }
    } catch (error) {
      if (terminalsAreGone(error)) {
        stopped += processIds.size
      } else {
        timedOut = fail(error)
      }
    }
  }
  if (failure && !survived) {
    throw failure.error
  }
  return { stopped, survived }
}

/** Probe outside frame handling; support restates running commands as stoppable. */
export function startCodexTerminalStopProbe(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  session: CodexSession,
  deps: Pick<CodexStructuredSessionAdapterDeps, 'requestTimeoutMs' | 'logger'>
): void {
  if (!session.backgroundTasks.beginTerminalStopProbe()) {
    return
  }
  void probeCodexBackgroundTerminals(
    session.connection,
    session.threadId,
    deps.requestTimeoutMs
  ).then((support) => {
    if (sessions.get(sessionId) !== session || session.ended) {
      return
    }
    try {
      session.backgroundTasks.settleTerminalStopProbe(support)
      session.backgroundTasks.publishChildWork()
    } catch (error) {
      deps.logger?.warn('Codex background-terminal stops could not be published', {
        scope: 'codex-background-terminals',
        sessionId,
        error
      })
    }
  })
}

/** Ends backgrounded commands that Codex no longer lists (openai/codex#53488). */
export function settleCodexUnprovenCommands(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  session: CodexSession,
  deps: Pick<CodexStructuredSessionAdapterDeps, 'requestTimeoutMs' | 'logger'>
): void {
  // Codex's answer passes a held replay, which may still hold these commands' output or end.
  if (
    session.ended ||
    sessions.get(sessionId) !== session ||
    session.connection.relay?.holdsOutput?.()
  ) {
    return
  }
  for (const [threadId, unproven] of session.backgroundTasks.takeUnprovenCommands()) {
    // Awaiting approval, now or when the list lands, a command may have no process to list yet.
    const mayHaveProcess = (itemId: string) => !session.prompts.awaitsAnswer(threadId, itemId)
    const itemIds = unproven.filter(mayHaveProcess)
    if (itemIds.length === 0) {
      continue
    }
    let inFlight = inFlightCommandChecks.get(session)
    if (!inFlight) {
      inFlight = new Set()
      inFlightCommandChecks.set(session, inFlight)
    }
    const check = listCodexThreadBackgroundTerminals(
      session.connection,
      threadId,
      deps.requestTimeoutMs
    )
      .then((terminals) => {
        if (sessions.get(sessionId) !== session || session.ended) {
          return
        }
        // A Codex that can't list terminals can't prove any command ended.
        if (terminals === null) {
          session.backgroundTasks.noteTerminalListUnsupported()
          return
        }
        const listed = {
          itemIds: new Set(terminals.flatMap(({ itemId }) => itemId ?? [])),
          processIds: new Set(terminals.map(({ processId }) => processId))
        }
        const ended = session.backgroundTasks.endUnlisted(
          threadId,
          itemIds.filter(mayHaveProcess),
          listed
        )
        const admission = session.translator?.settleGoneCommands(session, threadId, ended)
        if (admission && !admission.accepted) {
          deps.logger?.warn('Codex commands that ended unseen could not be settled in the chat', {
            scope: 'codex-background-terminals',
            sessionId,
            reason: admission.reason
          })
        }
        session.backgroundTasks.adoptListed(terminals)
        session.backgroundTasks.publishChildWork()
      })
      .catch((error: unknown) => {
        if (error instanceof CodexAppServerTimeoutError) {
          // A slow answer proves nothing; the session's next frame or idle sweep asks again.
          session.backgroundTasks.markUnprovenCommands(threadId, itemIds)
        } else {
          deps.logger?.warn('Codex background commands could not be checked', {
            scope: 'codex-background-terminals',
            sessionId,
            error
          })
        }
      })
      .finally(() => {
        inFlight.delete(check)
        if (inFlight.size === 0) {
          inFlightCommandChecks.delete(session)
        }
      })
    inFlight.add(check)
  }
}

/** Re-checks surviving backgrounded processes on idle sweeps so a command that exited silently
 *  after an earlier check (or timed out while idle) does not stay stuck until another turn ends. */
export function reconcileCodexStaleBackgroundCommands(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  deps: Pick<CodexStructuredSessionAdapterDeps, 'requestTimeoutMs' | 'logger'>
): boolean {
  const session = sessions.get(sessionId)
  if (
    !session ||
    session.ended ||
    session.dispatchPending ||
    (session.activeTurnIds?.size ?? 0) > 0 ||
    session.connection.relay?.holdsOutput?.() ||
    session.backgroundTasks.terminalListUnsupported ||
    (inFlightCommandChecks.get(session)?.size ?? 0) > 0
  ) {
    return false
  }
  const marked = session.backgroundTasks.markBackgroundedProcessesUnproven()
  if (marked || session.backgroundTasks.hasUnprovenCommands) {
    settleCodexUnprovenCommands(sessions, sessionId, session, deps)
  }
  return false
}

/** Runs async background-work probes after a frame's journal and child-work writes land. */
export function runCodexBackgroundWorkProbes(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  session: CodexSession,
  deps: Pick<CodexStructuredSessionAdapterDeps, 'requestTimeoutMs' | 'logger'>
): void {
  startCodexTerminalStopProbe(sessions, sessionId, session, deps)
  settleCodexUnprovenCommands(sessions, sessionId, session, deps)
  resolveCodexSubagentEfforts(sessions, sessionId, session, deps)
}
