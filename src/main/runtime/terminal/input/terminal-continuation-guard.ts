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

  async prepareMoveInputCheck(ptyId: string) {
    const screen = await this.readCurrentTerminalWaitScreen(ptyId).catch(() => null)
    return () => {
      if (isPtyActivelyTyping(this.terminalRunFacts, ptyId)) {
        return 'typing' as const
      }
      if (!screen || screen.sequence < this.getPtyOutputSequence(ptyId)) {
        return 'screen_unavailable' as const
      }
      return this.composerDraft(ptyId, screen) ? ('draft' as const) : null
    }
  }

  protected retryContinuationOrPrompt(
    ...args: Parameters<OrcaRuntimeWithAgentPromptWriteGuards['resubmitHeldAgentPromptForSend']>
  ) {
    const [ptyId, generation, options, held] = args
    if (!options.manualContinuation) {
      return this.resubmitHeldAgentPromptForSend(...args)
    }
    if (!held.prompt) {
      return Promise.resolve(0)
    }
    let screen: RuntimeVisibleTerminalState | null | undefined
    return this.resubmitHeldAgentPromptForSend(
      ptyId,
      generation,
      {
        ...options,
        beforeWrite: async (id) => {
          await options.beforeWrite?.(id)
          screen = await this.readCurrentTerminalWaitScreen(id)
        }
      },
      {
        ...held,
        heldBudgetMs: 0,
        assertWritable: () => {
          held.assertWritable?.()
          options.manualContinuation?.()
          this.assertContinuationInputClear(ptyId, screen, held.prompt)
        }
      }
    )
  }

  private composerDraft(ptyId: string, screen: RuntimeVisibleTerminalState) {
    const agent = this.getPtyAgent(ptyId)
    return readAgentComposerDraftFromScreen(
      screen,
      this.readWholeScreenModel(ptyId)?.emulator.getCursorLineContext() ?? null,
      agent,
      agent === 'antigravity'
    )
  }

  protected assertContinuationInputClear(
    ptyId: string,
    screen: RuntimeVisibleTerminalState | null | undefined,
    expected?: string
  ) {
    if (
      !screen ||
      screen.sequence < this.getPtyOutputSequence(ptyId) ||
      isPtyActivelyTyping(this.terminalRunFacts, ptyId) ||
      this.readPtyDeliveryInputHold(ptyId) ||
      showsAgentDialog(screen.lines) ||
      readFreshComposerHold(screen.lines.join('\n'), screen.lines) ||
      this.composerDraft(ptyId, screen) !== expected
    ) {
      throw new Error('pane_restart_input_held')
    }
  }
}
