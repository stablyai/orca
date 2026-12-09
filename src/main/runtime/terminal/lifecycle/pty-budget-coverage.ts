import { RuntimeTerminalWorkerModelWait } from './terminal-worker-model-wait'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export abstract class RuntimePtyBudgetCoverage extends RuntimeTerminalWorkerModelWait {
  protected abstract endBotTerminalBudgetWork(sourceIds: readonly string[]): Promise<void>

  protected async noteBotBudgetTerminalExit(
    pty: RuntimePtyWorktreeRecord | undefined,
    panes: ReadonlySet<string>,
    certified: boolean
  ): Promise<void> {
    if (!certified || !pty) {
      return
    }
    const sources = [...panes].map((pane) => `terminal-pane:${pane}`)
    if (pty.launchToken) {
      sources.push(`terminal-token:${pty.launchToken}`)
    }
    await this.endBotTerminalBudgetWork(sources)
  }
}
