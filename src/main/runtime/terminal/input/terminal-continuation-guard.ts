import type { OrcaRuntimeWithCreateAgentPromptRenderGate } from './terminal-agent-prompt-render'
import { showsAgentDialog } from '../wait/claude-open-dialog-hold'
import { isPtyActivelyTyping } from '../wait/terminal-delivery-hold'
import { readFreshComposerHold } from '../wait/launched-agent-composer-readiness'
import { readAgentComposerDraftFromScreen } from './agent-composer-draft-reader'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import { OrcaRuntimeWithAgentPromptWriteGuards } from './terminal-agent-prompt-guards'

export abstract class OrcaRuntimeWithContinuationGuard extends OrcaRuntimeWithAgentPromptWriteGuards {
  protected abstract createAgentPromptRenderGate(
    ...args: Parameters<OrcaRuntimeWithCreateAgentPromptRenderGate['createAgentPromptRenderGate']>
  ): ReturnType<OrcaRuntimeWithCreateAgentPromptRenderGate['createAgentPromptRenderGate']>

  protected assertContinuationInputClear(
    ptyId: string,
    screen: RuntimeVisibleTerminalState | null | undefined
  ) {
    const agent = this.getPtyAgent(ptyId)
    if (
      !screen ||
      screen.sequence < this.getPtyOutputSequence(ptyId) ||
      isPtyActivelyTyping(this.terminalRunFacts, ptyId) ||
      this.readPtyDeliveryInputHold(ptyId) ||
      showsAgentDialog(screen.lines) ||
      readFreshComposerHold(screen.lines.join('\n'), screen.lines) ||
      readAgentComposerDraftFromScreen(
        screen,
        this.readWholeScreenModel(ptyId)?.emulator.getCursorLineContext() ?? null,
        agent,
        agent === 'antigravity'
      )
    ) {
      throw new Error('pane_restart_input_held')
    }
  }
}
