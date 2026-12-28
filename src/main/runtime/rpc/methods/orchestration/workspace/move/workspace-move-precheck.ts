import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { WorkspaceMoveParams } from '#shared/rpc-contract/orchestration/orchestration-workspace-move-params'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrchestrationWorkerServer } from '../../../../../orchestration/federation/environment-transport'
import { readServerLease } from '../../../../../orchestration/db/federation/federation-lease-store'
import { drainingHostIds } from '../../../../../orchestration/db/hosts/host-drain-store'
import type { ArchiveHost } from '../../worker/move/session-archive-relay'
import type { WorkspaceMoveDescription } from './workspace-move-source'
import { precheckWorkspaceHere, type WorkspacePrecheckReceipt } from './workspace-archive-restore'
import { messageOf, onHost, optional } from './workspace-move-calls'

const PRECHECK_TIMEOUT_MS = 30_000
const NO_EFFECTS = { effectsApplied: false } as const

type MoveParams = z.infer<typeof WorkspaceMoveParams>

/** Refuses a target that cannot take the workspace, with the reason, before anything moves. */
export async function precheckTarget(
  runtime: OrcaRuntimeService,
  params: MoveParams,
  place: WorkspaceMoveDescription,
  target: OrchestrationWorkerServer | null,
  to: ArchiveHost
): Promise<void> {
  const name = target?.name ?? 'this computer'
  const refuse = (reason: string): never => {
    throw new OrchestrationError(
      'move_refused',
      `${name} cannot take this workspace: ${reason}. No effects were applied.`,
      NO_EFFECTS
    )
  }
  if (place.busyChats > 0 && params.force !== true) {
    refuse(
      `${place.busyChats === 1 ? 'a chat is' : `${place.busyChats} chats are`} in a turn; move it when the turn ends, or force the move`
    )
  }
  if (target) {
    const state =
      readServerLease(runtime.parts.orchestration.getOrchestrationDb(), target.environmentId)
        ?.state ?? null
    if (state !== null && state !== 'live') {
      refuse(`it is ${state}`)
    }
    if (
      drainingHostIds(runtime.parts.orchestration.getOrchestrationDb()).has(target.environmentId)
    ) {
      refuse('it is draining')
    }
  }
  const room = await roomRefusal(runtime, place, target)
  if (room) {
    refuse(room)
  }
  const precheckParams = {
    kind: place.kind,
    ...optional('repo', params.repo ?? place.repoSelector),
    ...optional('cloneUrl', place.cloneUrl),
    ...optional('group', place.group),
    folderName: place.name
  }
  const answer = await onHost<WorkspacePrecheckReceipt>(runtime, to, {
    method: 'orchestration.workspaceMovePrecheck',
    params: precheckParams,
    timeoutMs: PRECHECK_TIMEOUT_MS,
    here: () => precheckWorkspaceHere(runtime, precheckParams)
  }).catch((error: unknown) => refuse(`it did not answer (${messageOf(error)})`))
  if (!answer.ok) {
    refuse(answer.reason)
  }
}

/** Placement's own fleet limits: the target must have room for the workspace's agents. */
async function roomRefusal(
  runtime: OrcaRuntimeService,
  place: WorkspaceMoveDescription,
  target: OrchestrationWorkerServer | null
): Promise<string | null> {
  const targetKey = target?.environmentId ?? null
  for (const agent of new Set(place.agents.length > 0 ? place.agents : [undefined])) {
    const pick = await runtime.parts.orchestration
      .pickWorkerTarget({ needs: 'start', weight: 'light', ...(agent ? { agent } : {}) })
      .catch(() => null)
    if (pick && !pick.ok) {
      return `placement finds no room (${pick.reason})`
    }
    if (pick?.ok && !pick.targets.includes(targetKey)) {
      return agent
        ? `placement finds no room there for a ${agent} chat now (no free capacity, or no ${agent} login)`
        : 'placement finds no room there now'
    }
  }
  return null
}
