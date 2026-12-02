// Identities of one personal delegation to Orca Cloud (DESIGN 4.4.7). Every id derives from the start's
// retry key, so a retried start, a replayed PUT and a replayed settle all land on the same rows.
import { createHash } from 'node:crypto'

/** `worker-start --on cloud`. Resolved before any saved server, so it never names one. */
export const CLOUD_DELEGATION_TARGET = 'cloud'
/** The placement's environment: no saved environment has this id, so no paired-server path visits it. */
export const CLOUD_DELEGATION_ENVIRONMENT_ID = 'orca-cloud'
export const CLOUD_DELEGATION_SERVER_NAME = 'Orca Cloud'

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function isCloudDelegationTarget(on: string): boolean {
  return on.trim().toLowerCase() === CLOUD_DELEGATION_TARGET
}

/** One per Run; no remote_run_links row ever has it, so link joins skip cloud rows. */
export function cloudDelegationConversationId(runId: string): string {
  return `${CLOUD_DELEGATION_ENVIRONMENT_ID}:${runId}`
}

/** The Task a start creates, as remote-owned starts name theirs. */
export function cloudDelegationTaskId(requestKey: string): string {
  return `task_${sha256(`task\n${requestKey}`).slice(0, 12)}`
}

/** This Orca's Dispatch for the attempt; shaped like a local one so every dispatch selector reads it. */
export function cloudDelegationDispatchId(requestKey: string): string {
  return `ctx_${sha256(`cloud-delegation-dispatch\n${requestKey}`).slice(0, 12)}`
}

export function delegationAttemptId(dispatchId: string): string {
  return `cbd_${sha256(dispatchId).slice(0, 24)}`
}

/** The worker_done mail's id: a replayed result finds its mail already filed. */
export function delegationMailId(attemptId: string): string {
  return `msg_${sha256(`cloud-delegation:${attemptId}`).slice(0, 12)}`
}

/** The consumer Sandbox Control records: derived, so the installation id itself never leaves the host. */
export function delegationConsumer(installationId: string): string {
  return `cdc_${sha256(`orca-cloud-delegation-consumer\n${installationId}`).slice(0, 32)}`
}

/** Request ids are per intent, so a replay is the same request and a new intent is a new one. */
export function delegationRequestId(
  attemptId: string,
  intent: 'put' | 'consume' | 'cancel',
  generation = 0
): string {
  return `${intent}_${attemptId.slice('cbd_'.length)}_${generation}`
}
