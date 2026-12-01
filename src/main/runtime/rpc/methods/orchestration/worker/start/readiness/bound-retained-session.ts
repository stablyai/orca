import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { isEquivalentPaneKey } from '../../../../../../orchestration/db/pane-key-match'
import type { AgentPromptExpectedBinding } from '../../../../../../terminal/input/agent-prompt-write-options'

/** A `--same-session` retry's session as its bind recorded it, in the same tick as the bind. */
export type BoundRetainedSession = {
  resourceId: string
  paneKey: string
  processIncarnation: string
  /** The PTY and native process behind the handle then; the runtime's writer refuses any other. */
  recipient: AgentPromptExpectedBinding
}

type BoundSessionRuntime = Pick<
  OrcaRuntimeService,
  | 'getOrchestrationDispatchAuthority'
  | 'getTerminalPaneKey'
  | 'getTerminalProcessIncarnation'
  | 'getTerminalPromptRequestBinding'
>

/**
 * Fences every write of a same-session brief to the bound session. `assertReached` runs last in
 * the writer's own check, with no await between it and the PTY write it admits; `settle` turns a
 * send that failed after a write was accepted into an unknown outcome, since part of the brief
 * reached the bound session (never a replacement), so the start is not reported as having sent
 * nothing, while one refused before any write stays a clean failure.
 */
export function createBoundRetainedSessionFence(args: {
  runtime: BoundSessionRuntime
  db: OrchestrationDb
  dispatchId: string
  handle: string
  session: BoundRetainedSession
}): {
  assertReached: (ptyId: string) => void
  noteWritten: () => void
  settle: (error: unknown) => unknown
} {
  // Writes the host accepted, counted by the writer after each one: not checks that passed, since
  // the writer can still refuse after them (a permission prompt, a closed PTY).
  let written = 0
  const assertReached = (ptyId: string): void => {
    if (!boundSessionStillReached(args, ptyId)) {
      throw written === 0
        ? new OrchestrationError(
            'worker_identity_changed',
            'The retained session was replaced or released after the retry bound it, so no part of the brief was sent.'
          )
        : partialBriefError()
    }
  }
  return {
    // Synchronous, with the runtime's own checks right before every write, held Enters included.
    assertReached,
    noteWritten: () => {
      written += 1
    },
    settle: (error) => {
      if (written === 0) {
        // Nothing reached the terminal; the writer's own binding refusal reads as the replacement.
        return error instanceof Error && error.message === 'terminal_handle_stale'
          ? new OrchestrationError(
              'worker_identity_changed',
              'The retained session was replaced after the retry bound it, so no part of the brief was sent.'
            )
          : error
      }
      // A stop or abandon that landed meanwhile owns the outcome, as on any other start.
      if (args.db.getWorkerDispatch(args.dispatchId)?.state !== 'starting') {
        return error
      }
      return error instanceof OrchestrationError && error.code === 'operation_unknown'
        ? error
        : partialBriefError(error)
    }
  }
}

function boundSessionStillReached(
  {
    runtime,
    db,
    dispatchId,
    handle,
    session
  }: Parameters<typeof createBoundRetainedSessionFence>[0],
  ptyId: string
): boolean {
  const live = runtime.getOrchestrationDispatchAuthority(handle)
  const paneKey = live?.paneKey ?? runtime.getTerminalPaneKey(handle)
  const incarnation = live?.processIncarnation ?? runtime.getTerminalProcessIncarnation(handle)
  let recipient: AgentPromptExpectedBinding | null
  try {
    recipient = runtime.getTerminalPromptRequestBinding(handle)
  } catch {
    recipient = null
  }
  const held = db.getWorkerTerminalResourceByOwner(dispatchId)
  return Boolean(
    paneKey &&
    isEquivalentPaneKey(paneKey, session.paneKey) &&
    incarnation === session.processIncarnation &&
    ptyId === session.recipient.ptyId &&
    recipient?.ptyId === session.recipient.ptyId &&
    recipient.processIncarnation === session.recipient.processIncarnation &&
    held?.id === session.resourceId &&
    held.ownership_state === 'owned' &&
    held.process_incarnation === session.processIncarnation
  )
}

function partialBriefError(cause?: unknown): OrchestrationError {
  const why = cause instanceof Error ? ` (${cause.message})` : ''
  return new OrchestrationError(
    'operation_unknown',
    `The brief was interrupted after Orca began writing it${why}: what was written reached the retained session, and nothing was written to any process that replaced it. Check that session before retrying.`
  )
}
