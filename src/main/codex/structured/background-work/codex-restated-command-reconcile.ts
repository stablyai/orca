/**
 * A command restated at a reattach ends only on its own exit line, which a process that died while
 * no app was attached never sends: its row and transcript card would read running, and hold the
 * agent from the idle stop, for good. Codex lists every background terminal a thread still runs,
 * so a command it can vouch for that the list leaves out is gone. A list that fails or that this
 * Codex can't give proves nothing, so those rows stay.
 */
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-request-error'
import type { CodexBackgroundTaskTracker } from './codex-background-task-tracker'
import type { CodexCommandLiveness } from './codex-background-command-tracker'
import {
  listCodexThreadBackgroundTerminals,
  type CodexBackgroundTerminal
} from './codex-background-terminals'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

type CodexTerminalRpc = Pick<CodexAppServerConnection, 'request'>

/** By the item that started it when Codex names one; an older Codex's list only has process ids. */
function isGone(command: CodexCommandLiveness, terminals: readonly CodexBackgroundTerminal[]) {
  if (terminals.length === 0) {
    return true
  }
  if (terminals.every((terminal) => terminal.itemId !== undefined)) {
    return !terminals.some((terminal) => terminal.itemId === command.itemId)
  }
  return (
    command.processId !== undefined &&
    !terminals.some((terminal) => terminal.processId === command.processId)
  )
}

/**
 * The commands it ended. They are read before the first request, so a command that starts
 * meanwhile is never judged against a list taken before it; each is checked again as the answer
 * lands, since a turn may have started on its thread meanwhile.
 */
export async function reconcileRestatedCodexCommands(
  rpc: CodexTerminalRpc,
  tracker: Pick<CodexBackgroundTaskTracker, 'checkableCommands' | 'endGoneCommands'>,
  options: { timeoutMs: number | undefined; isCurrent: () => boolean }
): Promise<{ threadId: string; itemId: string }[]> {
  const byThread = new Map<string, CodexCommandLiveness[]>()
  for (const command of tracker.checkableCommands()) {
    byThread.set(command.threadId, [...(byThread.get(command.threadId) ?? []), command])
  }
  const gone: string[] = []
  for (const [threadId, commands] of byThread) {
    if (!options.isCurrent()) {
      return []
    }
    let terminals: CodexBackgroundTerminal[] | null
    try {
      terminals = await listCodexThreadBackgroundTerminals(rpc, threadId, options.timeoutMs)
    } catch (error) {
      // An app-server that isn't answering would make each later thread wait out its own deadline.
      if (error instanceof CodexAppServerTimeoutError) {
        break
      }
      continue
    }
    if (terminals === null) {
      // This Codex can't list terminals for any thread.
      break
    }
    for (const command of commands) {
      if (isGone(command, terminals)) {
        gone.push(command.key)
      }
    }
  }
  return gone.length > 0 && options.isCurrent() ? tracker.endGoneCommands(gone) : []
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
    timeoutMs: deps.requestTimeoutMs,
    isCurrent
  })
    .then((ended) => {
      if (ended.length === 0 || !isCurrent()) {
        return
      }
      // Their transcript cards end too, so they don't keep spinning beside a cleared row.
      const admission = session.translator?.settleGoneCommands(ended)
      if (admission && !admission.accepted) {
        deps.logger?.warn('Codex gone commands could not be settled in the transcript', {
          scope: 'codex-background-terminals',
          sessionId,
          reason: admission.reason
        })
      }
      session.backgroundTasks.publishChildWork()
    })
    .catch((error: unknown) => {
      deps.logger?.warn('Codex restated commands could not be reconciled', {
        scope: 'codex-background-terminals',
        sessionId,
        error
      })
    })
}
