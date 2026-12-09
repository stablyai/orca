import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { RuntimeTerminalWorkerModelWait } from './terminal-worker-model-wait'
import {
  botBudgetTerminalProcessSource,
  BotBudgetTerminalProcessSources
} from '../../bot-budget-terminal-source'

type BudgetExit = { processSource: string; launchToken: string | null }

export abstract class RuntimePtyBudgetCoverage extends RuntimeTerminalWorkerModelWait {
  private readonly budgetProcesses = new BotBudgetTerminalProcessSources(this.runtimeId)

  protected abstract endBotTerminalBudgetWork(sourceIds: readonly string[]): Promise<void>

  activeBotBudgetTerminalSource(
    ptyId: string,
    incarnationId: string | null | undefined
  ): string | null {
    const pty = this.ptysById.get(ptyId)
    if (!pty || pty.incarnationId !== (incarnationId ?? null)) {
      return botBudgetTerminalProcessSource(ptyId, incarnationId)
    }
    const verdict = this.getPtyLivenessVerdict(ptyId)
    if (
      !pty.connected &&
      verdict?.status === 'exited' &&
      verdict.incarnationId === (incarnationId ?? undefined)
    ) {
      return null
    }
    return this.budgetProcesses.of(pty, this.getPtyLifecycleGeneration(pty.ptyId))
  }

  protected captureBotBudgetTerminalExit(
    pty: RuntimePtyWorktreeRecord | undefined
  ): BudgetExit | undefined {
    return pty
      ? {
          processSource: this.budgetProcesses.of(pty, this.getPtyLifecycleGeneration(pty.ptyId)),
          launchToken: pty.launchToken
        }
      : undefined
  }

  protected async noteBotBudgetTerminalExit(
    pty: BudgetExit | undefined,
    panes: ReadonlySet<string>,
    certified: boolean
  ): Promise<void> {
    if (!certified || !pty) {
      return
    }
    const sources = [...panes].map((pane) => `terminal-pane:${pane}`)
    sources.push(pty.processSource)
    if (pty.launchToken) {
      sources.push(`terminal-token:${pty.launchToken}`)
    }
    await this.endBotTerminalBudgetWork(sources)
  }
}
