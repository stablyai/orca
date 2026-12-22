import type { OrcaRuntimeWithCreateAgentPromptRenderGate } from './terminal-agent-prompt-render'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { selectFreshExplicitAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { showsClaudeQuestion, showsAgentDialog } from '../wait/claude-open-dialog-hold'
import { isPtyActivelyTyping } from '../wait/terminal-delivery-hold'
import { readFreshComposerHold } from '../wait/launched-agent-composer-readiness'
import {
  isAntigravityProviderComposerEmpty,
  readRecognizedAgentComposerDraftFromContext,
  readAgentComposerDraftFromScreen
} from './agent-composer-draft-reader'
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
      if (this.composerDraft(ptyId, screen)) {
        return 'draft' as const
      }
      if (showsAgentDialog(screen.lines)) {
        const typed = this.terminalRunFacts.readLastTypedInputAt(ptyId)
        if (typed !== null) {
          const join = this.readHookRowJoinForPty(ptyId)
          const row = join && selectFreshExplicitAgentStatusRow(join, { ignoreStaleness: true })
          if (
            !row ||
            (row.state !== 'waiting' && row.state !== 'blocked') ||
            typed >= row.stateStartedAt
          ) {
            return 'draft' as const
          }
        }
        // A restored free answer can predate this runtime's input history.
        if (
          showsClaudeQuestion(screen.lines) &&
          !screen.lines
            .slice(-14)
            .some((line) => /^\s*(?:\u276f\s*)?\d+\. Type something\.?\s*$/.test(line))
        ) {
          return 'draft' as const
        }
        return null
      }
      const agent = this.getPtyAgent(ptyId)
      if (agent === 'antigravity' && isAntigravityProviderComposerEmpty(screen)) {
        return null
      }
      const context = this.providerSnapshotPreferredPtys.has(ptyId)
        ? null
        : (this.readWholeScreenModel(ptyId)?.emulator.getCursorLineContext() ?? null)
      const draft = readRecognizedAgentComposerDraftFromContext(
        context,
        agent,
        agent === 'antigravity'
      )
      return draft === '' ? null : draft ? ('draft' as const) : ('screen_unavailable' as const)
    }
  }

  protected async guardContinuationOrPrompt(
    ...args: Parameters<OrcaRuntimeWithAgentPromptWriteGuards['guardAgentPromptSubmit']>
  ) {
    const [, ptyId, options] = args
    const guard = await this.guardAgentPromptSubmit(...args)
    if (!options.manualContinuation || guard.held) {
      return guard
    }
    const { screen, checkNow } = guard
    guard.checkNow = (current) =>
      !screen ||
      screen.sequence < this.getPtyOutputSequence(ptyId) ||
      showsAgentDialog(screen.lines)
        ? 'agent-interactive-prompt'
        : (checkNow?.(current) ?? null)
    return guard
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
      (expected === undefined
        ? !!this.composerDraft(ptyId, screen)
        : !isHeldAgentPromptDraft(this.composerDraft(ptyId, screen), expected, 0))
    ) {
      throw new Error('pane_restart_input_held')
    }
  }
}
