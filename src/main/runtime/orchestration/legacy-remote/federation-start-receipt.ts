import { stripClaudePinnedLaunchMarker } from '../../../../shared/claude/claude-pinned-launch-error'
import { formatTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import type { OrchestrationDb } from '../db/orchestration-db'
import { isFederationEffectUnknown } from './federation-effects'
import type { WorkerSetupReceipt } from '../../rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import type { OrchestrationWorkerLaunchReceipt } from '../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'

export function failFederatedAttachmentWithReceipt(args: {
  db: OrchestrationDb
  dispatchId: string
  runtimeEpoch: string
  failedStage: string
  error: unknown
  setup: WorkerSetupReceipt
  launch: OrchestrationWorkerLaunchReceipt
  warning?: string
}): unknown {
  const reason = stripClaudePinnedLaunchMarker(
    formatTerminalStartFailure(args.error) ??
      (args.error instanceof Error ? args.error.message : String(args.error))
  )
  const unknown = isFederationEffectUnknown(args.error, args.failedStage)
  const attachment = args.db.remoteAuthority.failRemoteAttachment(
    args.dispatchId,
    args.failedStage,
    reason,
    unknown
  )
  return {
    dispatchId: args.dispatchId,
    state: attachment.state === 'start_unknown' ? 'outcome_unknown' : attachment.state,
    stage: attachment.stage,
    runtimeEpoch: args.runtimeEpoch,
    failedStage: args.failedStage,
    lastError: reason,
    setup: args.setup,
    launch: args.launch,
    ...(args.warning ? { warning: args.warning } : {}),
    effects: JSON.parse(attachment.effects) as unknown[],
    residualResources: JSON.parse(attachment.residual_resources) as unknown[]
  }
}
