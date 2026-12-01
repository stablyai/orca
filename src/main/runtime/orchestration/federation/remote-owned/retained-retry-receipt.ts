import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import type { WorkerStartInput } from '../../../rpc/methods/orchestration/worker/start/worker-start-input'
import type { RpcContext } from '../../../rpc/core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { getLiveRemotePlacement } from '../../db/remote-owned/remote-placement-hold'
import {
  getOpenRemoteRunLink,
  remoteRunLinkPinMatches,
  remoteServerPin,
  type RemoteRunLinkRow
} from '../../db/remote-owned/remote-run-links'
import { workerLaunchAgent } from '../../workers/launch/worker-launch-observation'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { answeredWorktreeId, inServerTerms } from './remote-owned-answers'
import { callRemoteOwnedServer } from './remote-owned-calls'
import { earlierAttemptMayRun } from './remote-owned-start-settle'
import { remoteForwardKey, type RemoteForwardKey } from './remote-forward-caller'

export const StartedOnServer = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().min(1),
    taskId: z.string().optional(),
    run: z.object({ id: z.string().min(1) }).optional(),
    agent: z.string().nullable().optional(),
    launch: z.unknown().optional(),
    state: z.string().optional()
  })
)

const CompletedWorkerStart = lazyZodSchema(() =>
  z.object({
    state: z.literal('completed'),
    method: z.literal('orchestration.workerStart'),
    receipt: z.record(z.string(), z.unknown())
  })
)

export function previouslySentRetainedRetry(
  runtime: OrcaRuntimeService,
  ctx: Pick<RpcContext, 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'>,
  params: Pick<WorkerStartInput, 'reuseRetainedSession' | 'task' | 'from' | 'retryOf'>,
  server: OrchestrationWorkerServer,
  requestId: string | undefined
): { link: RemoteRunLinkRow; forward: RemoteForwardKey; taskId: string } | undefined {
  if (!params.reuseRetainedSession || !params.task || !requestId) {
    return undefined
  }
  const db = runtime.getOrchestrationDb()
  const forward = remoteForwardKey(runtime, ctx, params.from, requestId)
  const placement = getLiveRemotePlacement(db, params.task)
  if (
    !forward ||
    !placement ||
    placement.request_key !== forward.key ||
    placement.never_sent_at !== null ||
    (placement.state === 'reserved' && placement.dispatch_id !== params.retryOf)
  ) {
    return undefined
  }
  const link = getOpenRemoteRunLink(db, placement.conversation_id)
  return link && remoteRunLinkPinMatches(link, remoteServerPin(server))
    ? { link, forward, taskId: params.task }
    : undefined
}

export async function readRetainedRetryReceipt(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  retryOf: string | undefined,
  { link, forward, taskId }: NonNullable<ReturnType<typeof previouslySentRetainedRetry>>
) {
  const response = await callRemoteOwnedServer(runtime, link, {
    method: 'orchestration.requestShow',
    params: { request: forward.key },
    timeoutMs: ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
    whileLink: ['open']
  }).catch(() => undefined)
  const completed = CompletedWorkerStart.safeParse(response)
  if (!completed.success) {
    throw earlierAttemptMayRun(server.name)
  }
  const { receipt } = completed.data
  const started = StartedOnServer.safeParse(receipt)
  if (!started.success || started.data.taskId !== taskId || started.data.dispatchId === retryOf) {
    throw earlierAttemptMayRun(server.name)
  }
  return {
    identity: {
      conversationId: link.conversation_id,
      taskId,
      dispatchId: started.data.dispatchId,
      requestKey: forward.key,
      peerRunId: started.data.run?.id,
      agent: started.data.agent ?? workerLaunchAgent(started.data.launch),
      worktreeId: answeredWorktreeId(receipt)
    },
    answer: {
      ...inServerTerms(receipt, { server: server.name, forward }),
      taskId,
      runId: link.run_id,
      runCreated: false,
      ...(started.data.run ? { serverRunId: started.data.run.id } : {})
    }
  }
}
