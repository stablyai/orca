import { BotBudgetTerminalSourceEnds } from './bot-budget-terminal-source-ends'
import { beginBotBudgetTerminalLaunch } from './bot-budget-terminal-launch'
import { OrcaRuntimeWithWindowOwnership } from './window-ownership/orca-runtime-window-ownership'
import type { OrcaRuntimeService } from './orca-runtime'
import {
  requireBotBudgetLaunchAdmission,
  refreshBotBudgetDispatchCoverage
} from './bot-budget-launch-admission'

export abstract class OrcaRuntimeWithBotBudgetCoverage extends OrcaRuntimeWithWindowOwnership {
  private readonly terminalBudgetEnds = new BotBudgetTerminalSourceEnds(
    async (sourceId, now) => {
      const store = await this.openAgentSessionRecordStore()
      await store.botBudgets.endUnavailable({ sourceId, now })
    },
    (error) => console.warn('[bots] terminal budget coverage could not be settled', error)
  )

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
    sourceIds: readonly string[],
    observedAt = Date.now()
  ): Promise<void> {
    await this.terminalBudgetEnds.record(sourceIds, observedAt)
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
