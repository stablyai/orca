import type { z } from 'zod'
import type { RpcContext } from '../../../../core'
import { ChatWorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-move-params'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { parseOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import { isPersonCaller } from '../../access/worker-approval-access'
import { refuseWhenWorkerFleetOff } from '../../../../../orchestration/federation/worker-fleet-switch'
import { moveCallerContext } from '../move/worker-move-coordinator'
import { startWorker } from '../worker-start-method'
import { COORDINATOR_HOST_ID } from '../../../../../../../shared/orchestration/hosts/host-registry-contract'
import { MOVE_TO_HERE } from '../move/worker-move-plan'

export const ORCHESTRATION_CHAT_WORKER_START_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.chatWorkerStart',
    // No declared caller: a chat is never one. The person is checked here and the start acts as the chat.
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ChatWorkerStartParams,
    handler: async (params, ctx) => startChatWorker(params, ctx)
  })
]

async function startChatWorker(
  params: z.infer<typeof ChatWorkerStartParams>,
  ctx: RpcContext
): Promise<unknown> {
  if (!isPersonCaller(ctx) || !parseOrcaSessionAddress(params.chat)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Only a person starts a worker for a chat, named by its Orca session ID. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const acting = await moveCallerContext(ctx, params.chat)
  const values = {
    spec: params.spec,
    from: params.chat,
    ...(params.agent ? { agent: params.agent } : {})
  }
  const on = params.on ?? (params.pool ? `pool=${params.pool}` : undefined)
  if (!on || on === COORDINATOR_HOST_ID || on === MOVE_TO_HERE) {
    return startWorker(WorkerStartParams.parse(values), acting)
  }
  refuseWhenWorkerFleetOff(ctx.runtime, 'Starting a worker on another computer')
  return startPlaced(acting, { ...values, on })
}

/** The path `worker-start --on <host>|any|pool=<name>` takes: placement picks the host (a pool may
 *  make a pod), then the start runs there, or by today's remote attachment on an older host. */
async function startPlaced(ctx: RpcContext, values: Record<string, unknown>): Promise<unknown> {
  const { runtime } = ctx
  const { placeWorkerStart } =
    await import('../../../../../orchestration/hosts/host-worker-start-placement')
  const { linkStart } = await import('../../../../../orchestration/hosts/host-start-routing')
  const { serverOwnsPlacedWorkers, startRemoteOwnedWorker } =
    await import('../../../../../orchestration/federation/remote-owned/remote-owned-start')
  const placed = await placeWorkerStart(runtime, values, ctx, undefined)
  try {
    const start = WorkerStartParams.parse(
      // Another host has no checkout of the chat's workspace: it makes its own, as a move does.
      placed.values.on ? { ...placed.values, worktree: 'new-top-level' } : placed.values
    )
    const server = start.on ? await runtime.resolveOrchestrationWorkerServer(start.on) : null
    const result =
      server && (await serverOwnsPlacedWorkers(runtime, server))
        ? await startRemoteOwnedWorker(runtime, start, ctx, undefined)
        : await startWorker(start, ctx)
    linkStart(runtime, placed, result)
    return result
  } finally {
    placed.release()
  }
}
