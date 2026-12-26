import { hostname } from 'node:os'
import { defineMethod, type RpcContext } from '../../core'
import {
  SpaceReclaimApplyParams,
  SpaceReclaimScanParams
} from '../../../../../shared/rpc-contract/workspaces/space-reclaim-params'
import { scanSpaceReclaim } from '../../../../workspaces/space-reclaim/space-reclaim-scan'
import {
  applySpaceReclaimCandidate,
  type SpaceReclaimApplied
} from '../../../../workspaces/space-reclaim/space-reclaim-apply'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { recordFleetEvent } from '../../../orchestration/fleet-dashboard/fleet-event-bus'
import { COORDINATOR_HOST_ID } from '../../../../../shared/orchestration/hosts/host-registry-contract'
import { formatBytes } from '../../../../../shared/text/format-bytes'

function callerLabel(ctx: Pick<RpcContext, 'caller' | 'clientKind'>): string {
  if (ctx.caller?.kind === 'desktop') {
    return 'the Orca app here'
  }
  if (ctx.caller?.kind === 'paired-device') {
    const kind = ctx.clientKind === 'mobile' ? 'paired phone' : 'paired Orca'
    return `${kind} ${ctx.caller.deviceId.slice(0, 8)}`
  }
  return 'unknown caller'
}

/** One Fleet history row per apply, kept or refused: what, how much and who; never the path. */
export function logSpaceReclaim(
  ctx: RpcContext,
  applied: SpaceReclaimApplied,
  candidateId: string
): void {
  const { result, candidate } = applied
  const what = candidate
    ? `${candidate.reason} ${candidate.displayName}`
    : candidateId.split(':', 1)[0]
  const outcome = result.ok
    ? `freed ${formatBytes(result.freedBytes ?? 0)}`
    : `refused (${result.reason})`
  const line = `${what}, ${outcome}, by ${callerLabel(ctx)}`
  console.info(`[space] reclaim ${line}`)
  const db = ctx.runtime.getExistingOrchestrationDb()
  if (db) {
    recordFleetEvent(db, {
      kind: 'space_reclaimed',
      environmentId: COORDINATOR_HOST_ID,
      name: hostname(),
      pool: null,
      dispatchId: null,
      reason: line
    })
  }
}

/** Space's reclaim list for the host that answers: desktops and paired servers alike. */
export const SPACE_RECLAIM_METHODS = [
  // Read-only: agents may look at what fills a disk.
  defineMethod({
    name: 'workspaceSpace.reclaimScan',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SpaceReclaimScanParams,
    handler: async (params, { runtime, signal }) =>
      scanSpaceReclaim(runtime.requireStore(), { idleDays: params.idleDays, signal })
  }),
  defineMethod({
    name: 'workspaceSpace.reclaimApply',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SpaceReclaimApplyParams,
    handler: async (params, ctx) => {
      // Deleting is a person's call, like raising a host's trust: never an agent, the CLI or another Orca's worker.
      if (!isPersonCaller(ctx)) {
        throw new OrchestrationError(
          'forbidden',
          'Freeing space is done by a person in the Orca app or on a paired phone, not from the CLI, an agent or another Orca. No effects were applied.',
          { effectsApplied: false }
        )
      }
      const applied = await applySpaceReclaimCandidate(params.scanId, params.candidateId)
      logSpaceReclaim(ctx, applied, params.candidateId)
      return applied.result
    }
  })
]
