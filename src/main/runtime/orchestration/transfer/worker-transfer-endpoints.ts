import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { getRemoteDispatch } from '../db/remote-owned/remote-dispatch-records'
import {
  getRemoteRunLink,
  openRemoteRunLink,
  type RemoteRunLinkRow
} from '../db/remote-owned/remote-run-links'
import { checkStartTarget, refuseUntrustedHost } from '../hosts/host-start-target'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import type { RpcContext } from '../../rpc/core'

/** One side of a transfer: this Orca, or a paired server reached through the Run's link to it. */
export type TransferEndpoint =
  | { kind: 'here'; environmentId: typeof COORDINATOR_HOST_ID; name: string }
  | { kind: 'server'; link: RemoteRunLinkRow; environmentId: string; name: string }

function refused(code: string, message: string): OrchestrationError {
  return new OrchestrationError(code, `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

function here(runtime: OrcaRuntimeService): TransferEndpoint {
  return {
    kind: 'here',
    environmentId: COORDINATOR_HOST_ID,
    name: runtime.parts.host.readMachineName()
  }
}

/** Where a worker of this coordinator runs, and its Run. */
export function dispatchEndpoint(
  runtime: OrcaRuntimeService,
  dispatchId: string
): { endpoint: TransferEndpoint; runId: string } {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const remote = getRemoteDispatch(db, dispatchId)
  if (remote) {
    const link = getRemoteRunLink(db, remote.conversation_id)
    if (!link || link.state !== 'open') {
      throw refused(
        'remote_link_closed',
        `${dispatchId} ran under a link to its server that is closed now (a reset or a re-pair).`
      )
    }
    refuseUntrustedHost(runtime, {
      environmentId: link.environment_id,
      name: link.server_name ?? link.environment_id,
      peerFingerprint: link.peer_fingerprint
    })
    return {
      endpoint: {
        kind: 'server',
        link,
        environmentId: link.environment_id,
        name: link.server_name ?? link.environment_id
      },
      runId: remote.run_id
    }
  }
  const local = db.dispatches.getDispatchContextById(dispatchId)
  const runId = local ? db.tasks.getTask(local.task_id)?.run_id : undefined
  if (!local || !runId || db.federatedDispatches.getFederatedDispatch(dispatchId)) {
    throw refused('dispatch_not_found', `No worker ${dispatchId} that this Orca coordinates.`)
  }
  return { endpoint: here(runtime), runId }
}

/** A host named as a target (`local` for this Orca): only one at trust restricted or owner. */
export async function hostEndpoint(
  runtime: OrcaRuntimeService,
  host: string,
  runId: string
): Promise<TransferEndpoint> {
  if (host === COORDINATOR_HOST_ID) {
    return here(runtime)
  }
  const server = await checkStartTarget(runtime, host, { refuseUntrusted: true })
  const link = openRemoteRunLink(
    runtime.parts.orchestration.getOrchestrationDb(),
    runId,
    server,
    (handle, type) => runtime.parts.mail.notifyMessageArrived(handle, type)
  )
  return { kind: 'server', link, environmentId: server.environmentId, name: server.name }
}

/**
 * Transfers stay inside one Run: a worker calling may only move its own Run's work. A person (the
 * owner's CLI or app) or the Run's coordinator names no worker and may move any.
 */
export function refuseOtherRunCaller(
  runtime: OrcaRuntimeService,
  ctx: Pick<RpcContext, 'orchestrationCaller'>,
  from: string | undefined,
  runId: string
): void {
  const caller = callerDispatch(runtime, ctx, from)
  if (caller && caller.runId !== runId) {
    throw refused(
      'forbidden',
      `${caller.dispatchId} works in another Run; it may move only its own Run's work.`
    )
  }
}

/** The worker the caller is, if it is one this Orca coordinates. */
export function callerDispatch(
  runtime: OrcaRuntimeService,
  ctx: Pick<RpcContext, 'orchestrationCaller'>,
  from: string | undefined
): { dispatchId: string; runId: string } | null {
  const session = ctx.orchestrationCaller?.orcaSessionId
  const handles = [
    ...(from ? [from] : []),
    ...(session ? [`${ORCA_SESSION_ADDRESS_PREFIX}${session}`] : [])
  ]
  const db = runtime.parts.orchestration.getOrchestrationDb()
  for (const handle of handles) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT below names these columns; SQLite returns them with these types.
    const row = db.db
      .prepare(
        `SELECT id, run_id FROM dispatch_contexts
         WHERE assignee_handle = ? ORDER BY rowid DESC LIMIT 1`
      )
      .get(handle) as { id: string; run_id: string } | undefined
    if (row) {
      return { dispatchId: row.id, runId: row.run_id }
    }
  }
  return null
}
