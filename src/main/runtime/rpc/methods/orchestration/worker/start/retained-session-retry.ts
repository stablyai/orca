import { ORCHESTRATION_RETRY_IN_RETAINED_SESSION_RUNTIME_CAPABILITY } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { WorkerStartInput } from './worker-start-input'

/**
 * `reuseRetainedSession` on a start this Orca runs: a paired Orca coordinating the Run asks for the
 * retry to run in the retried Dispatch's own session here, which only this host can name. Setting
 * `terminal` makes the ordinary explicit-terminal checks run and keeps the retried session unreleased.
 * Any other start here with the flag is refused, since a handle names a session only on its host.
 */
export function withRetainedSessionOfRetry(
  db: OrchestrationDb,
  params: WorkerStartInput,
  caller: OrchestrationEntryCaller | undefined
): WorkerStartInput {
  if (!params.reuseRetainedSession) {
    return params
  }
  if (params.on) {
    // The remote-owned route handles --on before this; only an older server's legacy path gets here.
    throw refused(
      `The server for --on ${params.on} is too old to retry in a retained session. Update Orca there, or retry without --same-session.`
    )
  }
  if (caller?.kind !== 'peer') {
    throw refused(
      '--same-session is only for --on; on this computer, pass the retained session with --terminal.'
    )
  }
  const retryOf = params.retryOf!
  const resource = db.getWorkerTerminalResourceByOwner(retryOf)
  if (
    db.getDispatchContextById(retryOf)?.task_id !== params.task ||
    resource?.ownership_state !== 'owned' ||
    resource.release_state !== 'not_requested'
  ) {
    throw refused(
      `Dispatch ${retryOf} has no retained session for Task ${params.task} on this server. Retry without --same-session.`
    )
  }
  return { ...params, terminal: resource.terminal_handle }
}

/** worker-start --on --same-session, before anything is reserved or sent: the server must take
 *  the flag, since an older one drops it and starts a fresh agent, and the retried attempt must be
 *  there. */
export async function refuseRetainedSessionRetryOn(
  params: Pick<WorkerStartInput, 'reuseRetainedSession'>,
  serverName: string,
  attemptHere: unknown,
  serverSupports: (capability: string) => Promise<boolean>
): Promise<void> {
  if (!params.reuseRetainedSession) {
    return
  }
  const reason =
    attemptHere !== undefined
      ? 'the retried attempt ran on this Orca, so that server has no session for it'
      : !(await serverSupports(ORCHESTRATION_RETRY_IN_RETAINED_SESSION_RUNTIME_CAPABILITY))
        ? 'that server is too old to retry in a retained session; update Orca there'
        : undefined
  if (reason) {
    throw refused(
      `--same-session cannot be used with --on ${serverName}: ${reason}, or retry without --same-session.`
    )
  }
}

function refused(message: string): OrchestrationError {
  return new OrchestrationError('invalid_argument', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}
