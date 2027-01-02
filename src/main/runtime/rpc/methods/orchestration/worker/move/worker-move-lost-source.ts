import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { isPersonCaller } from '../../access/worker-approval-access'
import { knownLost } from './resume-candidates'
import { canResumeOnSource, type LeaseHost } from './worker-move-leases'
import type { WorkerMoveCaller } from './worker-move'

const LOST_PROBE_MS = 10_000

/**
 * `--lost` skips the seal, so silence alone never allows it: the lease must already say lost (with
 * evidence, or a person's confirmation), its server was lost or its pool pod deleted after it
 * started, or a person asks and the server does not answer. Otherwise
 * a network blip could leave the agent running on the old host beside the resumed one.
 */
export async function requireLostSource(ctx: WorkerMoveCaller, dispatchId: string): Promise<void> {
  const { runtime } = ctx
  const record = getRemoteDispatch(runtime.parts.orchestration.getOrchestrationDb(), dispatchId)
  if (!record) {
    throw new OrchestrationError(
      'invalid_argument',
      `Dispatch ${dispatchId} runs on this computer; move it without --lost. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (knownLost(runtime, dispatchId)) {
    return
  }
  if (!isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'permission_denied',
      `Dispatch ${dispatchId} is not known lost; only a person may resume it with --lost. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const answered = await runtime.parts.orchestration
    .callOrchestrationWorkerServer(record.environment_id, 'status.get', undefined, LOST_PROBE_MS)
    .then(
      () => true,
      () => false
    )
  if (answered) {
    throw new OrchestrationError(
      'invalid_argument',
      `The server running Dispatch ${dispatchId} still answers; move it without --lost so it is stopped first. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  console.info('[orchestration] a person confirmed a lost worker for resume', dispatchId)
}

export function requireDifferentTargetOrRecreatedPod(
  runtime: LeaseHost,
  params: { dispatch: string; to: string },
  sourceId: string | null,
  targetId: string | null,
  kind: 'moving' | 'resuming'
): void {
  if (
    targetId === sourceId &&
    !(
      kind === 'resuming' &&
      targetId !== null &&
      canResumeOnSource(runtime, params.dispatch, targetId)
    )
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      `Dispatch ${params.dispatch} already runs on ${params.to}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}
