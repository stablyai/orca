import { beginBotBudgetTerminalLaunch } from './bot-budget-terminal-launch'
import { OrcaRuntimeWithClosedTabReopen } from './session-tabs/reopen/closed-tab-reopen-runtime'
import type { OrcaRuntimeService } from './orca-runtime'
import {
  requireBotBudgetLaunchAdmission,
  refreshBotBudgetDispatchCoverage
} from './bot-budget-launch-admission'

export abstract class OrcaRuntimeWithBotBudgetCoverage extends OrcaRuntimeWithClosedTabReopen {
  protected override async beginBotTerminalBudgetWork(
    this: OrcaRuntimeService,
    workspaceId: string,
    sourceId: string,
    inherited?: readonly string[]
  ): Promise<() => Promise<void>> {
    return beginBotBudgetTerminalLaunch(this, workspaceId, sourceId, inherited)
  }

  protected override async endBotTerminalBudgetWork(
    this: OrcaRuntimeService,
    sourceIds: readonly string[]
  ): Promise<void> {
    const now = Date.now()
    try {
      const store = await this.openAgentSessionRecordStore()
      for (const sourceId of sourceIds) {
        await store.botBudgets.endUnavailable({ sourceId, now })
      }
    } catch (error) {
      console.warn('[bots] terminal budget coverage could not be settled', error)
    }
  }

  protected override refreshBotBudgetDispatchCoverage(
    this: OrcaRuntimeService,
    dispatchId: string
  ): void {
    void refreshBotBudgetDispatchCoverage(this, dispatchId).catch((error: unknown) => {
      console.warn('[bots] worker budget coverage could not be refreshed', error)
    })
  }

  protected override async assertBotTerminalBudgetAllowed(
    this: OrcaRuntimeService,
    workspaceId: string
  ): Promise<void> {
    await requireBotBudgetLaunchAdmission(this, { workspaceIds: [workspaceId] })
  }
}
