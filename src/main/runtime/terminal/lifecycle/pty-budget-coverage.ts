import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { RuntimeTerminalWorkerModelWait } from './terminal-worker-model-wait'
import { botBudgetTerminalProcessSource } from '../../bot-budget-terminal-source'

export abstract class RuntimePtyBudgetCoverage extends RuntimeTerminalWorkerModelWait {
  protected abstract endBotTerminalBudgetWork(sourceIds: readonly string[]): Promise<void>

  protected async noteBotBudgetTerminalExit(
    pty: ReturnType<typeof captureExit>,
    panes: ReadonlySet<string>,
    certified: boolean
  ): Promise<void> {
    if (!certified || !pty) {
      return
    }
    const sources = [...panes].map((pane) => `terminal-pane:${pane}`)
    if (pty.incarnationId) {
      sources.push(botBudgetTerminalProcessSource(pty.ptyId, pty.incarnationId))
    }
    if (pty.launchToken) {
      sources.push(`terminal-token:${pty.launchToken}`)
    }
    await this.endBotTerminalBudgetWork(sources)
  }
}

export function captureExit(pty: RuntimePtyWorktreeRecord | undefined) {
  return pty
    ? {
        ptyId: pty.ptyId,
        incarnationId: pty.incarnationId,
        launchToken: pty.launchToken
      }
    : undefined
}
