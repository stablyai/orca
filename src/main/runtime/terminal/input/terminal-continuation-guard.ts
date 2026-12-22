import type { OrcaRuntimeWithCreateAgentPromptRenderGate } from './terminal-agent-prompt-render'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { selectFreshExplicitAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { moveScreenInput, showsMoveDialog } from './terminal-move-screen'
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

  private moveInputKnownClear(ptyId: string) {
    const facts = this.terminalRunFacts
    const typed = facts.readLastTypedInputAt(ptyId)
    if (typed === null) {
      return (
        facts.readMovePasteRevision(ptyId) === 0 &&
        facts.readProcessStartedAt(ptyId, this.ptysById.get(ptyId)?.incarnationId) !== null
      )
    }
    // Enter alone can be swallowed or advance just one page of a question.
    if (!facts.lastKeyWasEnter(ptyId)) {
      return false
    }
    const join = this.readHookRowJoinForPty(ptyId)
    const row = join && selectFreshExplicitAgentStatusRow(join, { ignoreStaleness: true })
    return (row?.turnStartedAt ?? 0) > typed
  }

  async prepareMoveInputCheck(ptyId: string) {
    const facts = this.terminalRunFacts
    const revision = facts.readTypedInputRevision(ptyId)
    const pasted = facts.readMovePasteRevision(ptyId)
    const screen = await this.readCurrentTerminalWaitScreen(ptyId).catch(() => null)
    return () => {
      if (
        facts.readTypedInputRevision(ptyId) !== revision ||
        facts.readMovePasteRevision(ptyId) !== pasted
      ) {
        return 'typing' as const
      }
      if (isPtyActivelyTyping(facts, ptyId)) {
        return 'typing' as const
      }
      const unknown = () => {
        if (this.moveInputKnownClear(ptyId)) {
          return null
        }
        return facts.readLastTypedInputAt(ptyId) === null && !pasted
          ? ('screen_unavailable' as const)
          : ('draft' as const)
      }
      if (!screen) {
        return unknown()
      }
      const agent = this.getPtyAgent(ptyId)
      const input = moveScreenInput(screen.lines, agent)
      if (input === 'draft' || this.composerDraft(ptyId, screen)) {
        return 'draft' as const
      }
      if (input === 'later-page') {
        return facts.readProcessStartedAt(ptyId) !== null && this.moveInputKnownClear(ptyId)
          ? null
          : ('draft' as const)
      }
      if (screen.sequence < this.getPtyOutputSequence(ptyId)) {
        return 'screen_unavailable' as const
      }
      if (input === 'empty') {
        return null
      }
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
      return draft === '' ? null : draft ? ('draft' as const) : unknown()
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
      !screen || screen.sequence < this.getPtyOutputSequence(ptyId) || showsMoveDialog(screen.lines)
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
      showsMoveDialog(screen.lines) ||
      readFreshComposerHold(screen.lines.join('\n'), screen.lines) ||
      (expected === undefined
        ? !!this.composerDraft(ptyId, screen)
        : !isHeldAgentPromptDraft(this.composerDraft(ptyId, screen), expected, 0))
    ) {
      throw new Error('pane_restart_input_held')
    }
  }
}
