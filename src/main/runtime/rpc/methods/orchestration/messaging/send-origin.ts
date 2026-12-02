import type { z } from 'zod'
import type { RpcContext } from '../../../core'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { SendParams } from './send-params'
import { isDispatchMutationMessageType } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { resolveWorkerReporterIdentity } from '../../../../orchestration/workers/reports/reminted-worker-reporter'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import { assertLifecycleCallerIsNotAnotherParty } from './lifecycle-caller-fence'

export function resolveSendOrigin(
  params: z.infer<typeof SendParams>,
  {
    runtime,
    orchestrationCaller,
    orchestrationCompatibilityCallerAuthority,
    orchestrationCompatibilityEvidence
  }: RpcContext,
  db: OrchestrationDb
) {
  const from = params.from ?? 'unknown'
  const reporter = resolveWorkerReporterIdentity(runtime, db, {
    from,
    authority: orchestrationCompatibilityCallerAuthority,
    hasSessionCaller: Boolean(orchestrationCaller),
    evidence: orchestrationCompatibilityEvidence
  })
  const sender = orchestrationCallerIdentity(runtime, {
    handle: from,
    session: orchestrationCaller,
    paneKey: reporter.paneKey
  })
  const senderPaneKey = sender.paneKey ?? undefined
  // Why: a session caller was already bound to its own identity at the dispatch entry.
  if (isDispatchMutationMessageType(params.type) && !orchestrationCaller) {
    assertLifecycleCallerIsNotAnotherParty(runtime, {
      from,
      fromPaneKey: senderPaneKey,
      evidence: orchestrationCompatibilityEvidence
    })
  }
  return {
    from,
    sender,
    senderPaneKey,
    processIncarnation: () => reporter.processIncarnation() ?? undefined
  }
}
