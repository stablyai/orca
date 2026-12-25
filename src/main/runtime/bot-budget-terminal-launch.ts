import { recordBotBudgetUnstartedWork } from './bot-budget-unstarted-work'
import type { OrcaRuntimeService } from './orca-runtime'
import { botBudgetAdmissionRefusal } from '../../shared/bots/bot-budget-refusal'
import { requireBotBudgetLaunchAdmission } from './bot-budget-launch-admission'

export async function beginBotBudgetTerminalLaunch(
  runtime: OrcaRuntimeService,
  workspaceId: string,
  sourceId: string,
  inherited: readonly string[] = []
): Promise<() => Promise<void>> {
  const observedAt = Date.now()
  const owners = [
    ...new Set([
      ...inherited,
      ...(await requireBotBudgetLaunchAdmission(runtime, { workspaceIds: [workspaceId] }))
    ])
  ]
  if (owners.length === 0) {
    return async () => {}
  }
  const store = await runtime.openAgentSessionRecordStore()
  const neverStarted = await recordBotBudgetUnstartedWork(runtime, owners, sourceId, {
    now: observedAt
  })
  try {
    for (const botId of owners) {
      const status = await store.botBudgets.apply({ action: 'status', botId })
      const refusal = botBudgetAdmissionRefusal(
        status.reason === 'available' ? { ...status, reason: 'accounting_unavailable' } : status
      )
      if (refusal) {
        throw refusal
      }
    }
  } catch (error) {
    await neverStarted()
    throw error
  }
  return neverStarted
}
