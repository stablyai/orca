import type { Session } from './session'
import type { SessionOutputPlane } from './session-output-plane'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  fitCompletedOutput,
  type TerminalCompletedOutput
} from '../../../shared/terminal/pty/launch/terminal-completed-output'

// Sessions that run one program instead of a shell; they keep no history.
const programSessions = new WeakMap<Session, { droppedStartupOutput?: () => boolean }>()

export function markProgramSession(session: Session, droppedStartupOutput?: () => boolean): void {
  programSessions.set(session, { droppedStartupOutput })
}

export function isProgramSession(session: Session): boolean {
  return programSessions.has(session)
}

export async function captureCompletedProgram(
  session: Session
): Promise<TerminalCompletedOutput | null> {
  await session.settleShellOwnershipConfirmation()
  return fitCompletedOutput(
    (scrollbackRows) => {
      const snapshot = session.getSnapshot({ scrollbackRows })
      return (
        snapshot && {
          data: snapshot.scrollbackAnsi + snapshot.rehydrateSequences + snapshot.snapshotAnsi,
          cols: snapshot.cols,
          rows: snapshot.rows,
          truncated: snapshot.scrollbackLines > scrollbackRows
        }
      )
    },
    programSessions.get(session)?.droppedStartupOutput?.() === true
  )
}

/** Drain the process owner's parser before the host reaps a program's final screen. */
export function finishProgramSessionExit(
  session: Session,
  exit: {
    code: number
    cause?: TerminalExitCause
    output: Pick<SessionOutputPlane, 'broadcastExit'>
    onExit?: (code: number) => void
  }
): void {
  const finish = (completed?: TerminalCompletedOutput): void => {
    exit.output.broadcastExit(exit.code, session.incarnationId, exit.cause, completed)
    exit.onExit?.(exit.code)
  }
  if (isProgramSession(session) && session.hasAttachedClients) {
    void captureCompletedProgram(session).then(
      (completed) => finish(completed ?? undefined),
      () => finish()
    )
  } else {
    finish()
  }
}
