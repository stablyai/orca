import { OrchestrationError } from '../../orchestration-error'

// What `--on <server>` sends there; send and reply --on stay peer mail.
export const SERVER_CALLS: ReadonlySet<string> = new Set([
  'orchestration.workerStart',
  'orchestration.workerList',
  'orchestration.requestShow'
])

/** For a caller whose own check only runs here: a call bound for a server is refused unsent. */
export function refuseServerCall(method: string, aboutRemoteWork: boolean): void {
  if (aboutRemoteWork || SERVER_CALLS.has(method)) {
    throw new OrchestrationError(
      'server_mail_unsupported',
      'This call belongs to a paired computer and cannot be sent from here.',
      { effectsApplied: false }
    )
  }
}
