/**
 * A command restated at a reattach ends only on its own exit line, which a process that died while
 * no app was attached never sends: its row would read running, and hold the agent from the idle
 * stop, for good. Codex lists every background terminal a thread still runs, so a command on an
 * idle thread that the list leaves out is gone. A list that fails or that this Codex can't give
 * proves nothing, so those rows stay.
 */
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-request-error'
import type { CodexBackgroundTaskTracker } from './codex-background-task-tracker'
import type { CodexCommandLiveness } from './codex-background-command-tracker'
import { listCodexThreadBackgroundTerminals } from './codex-background-terminals'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

type CodexTerminalRpc = Pick<CodexAppServerConnection, 'request'>

/** True when it ended any row. The rows are read before the first request, so a command that
 *  starts meanwhile is never judged against a list taken before it. */
export async function reconcileRestatedCodexCommands(
  rpc: CodexTerminalRpc,
  tracker: Pick<CodexBackgroundTaskTracker, 'idleThreadCommands' | 'endGoneCommands'>,
  options: { rootTurnRunning: boolean; timeoutMs: number | undefined; isCurrent: () => boolean }
): Promise<boolean> {
  const byThread = new Map<string, CodexCommandLiveness[]>()
  for (const command of tracker.idleThreadCommands(options.rootTurnRunning)) {
    byThread.set(command.threadId, [...(byThread.get(command.threadId) ?? []), command])
  }
  const gone: string[] = []
  for (const [threadId, commands] of byThread) {
    if (!options.isCurrent()) {
      return false
    }
    let listed: Set<string>
    try {
      const terminals = await listCodexThreadBackgroundTerminals(rpc, threadId, options.timeoutMs)
      if (terminals === null) {
        // This Codex can't list terminals for any thread.
        break
      }
      listed = new Set(terminals.map((terminal) => terminal.processId))
    } catch (error) {
      // An app-server that isn't answering would make each later thread wait out its own deadline.
      if (error instanceof CodexAppServerTimeoutError) {
        break
      }
      continue
    }
    for (const { key, processId } of commands) {
      // Without its process id, only a thread running no terminal at all proves it gone.
      if (processId !== undefined ? !listed.has(processId) : listed.size === 0) {
        gone.push(key)
      }
    }
  }
  return gone.length > 0 && options.isCurrent() && tracker.endGoneCommands(gone)
}

/** Runs once after a reattach restated its commands, outside frame handling. */
export function startCodexRestatedCommandReconcile(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  session: CodexSession,
  deps: Pick<CodexStructuredSessionAdapterDeps, 'requestTimeoutMs' | 'logger'>
): void {
  const isCurrent = () => sessions.get(sessionId) === session && !session.ended
  void reconcileRestatedCodexCommands(session.connection, session.backgroundTasks, {
    rootTurnRunning: (session.activeTurnIds?.size ?? 0) > 0,
    timeoutMs: deps.requestTimeoutMs,
    isCurrent
  })
    .then((ended) => {
      if (ended && isCurrent()) {
        session.backgroundTasks.publishChildWork()
      }
    })
    .catch((error: unknown) => {
      deps.logger?.warn('Codex restated commands could not be reconciled', {
        scope: 'codex-background-terminals',
        sessionId,
        error
      })
    })
}
