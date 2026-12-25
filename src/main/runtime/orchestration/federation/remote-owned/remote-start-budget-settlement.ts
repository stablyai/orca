import { readBotBudgetRemoteSource } from '../../../../../shared/bots/bot-budget-remote-source'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'

export async function reconcileRefusedRemoteStartBudget(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  botId: string,
  sourceId: string
): Promise<void> {
  const source = readBotBudgetRemoteSource(sourceId)
  if (!source) {
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selected numeric columns come from the persisted, host-proven refusal witness.
  const proofs = db.db
    .prepare(`SELECT send_attempt,refused_at FROM remote_placement_send_attempts
    WHERE task_id=? AND request_key=? AND conversation_id=? AND state='refused' AND refused_at IS NOT NULL`)
    .all(source.taskId, source.requestKey, source.conversationId) as {
    send_attempt: number
    refused_at: number
  }[]
  if (!proofs.length) {
    return
  }
  const store = await runtime.openAgentSessionRecordStore()
  for (const proof of proofs) {
    await store.botBudgets.markUnavailable({
      botId,
      sourceId,
      incarnation: String(proof.send_attempt),
      now: proof.refused_at,
      active: false,
      neverStarted: true
    })
  }
}
