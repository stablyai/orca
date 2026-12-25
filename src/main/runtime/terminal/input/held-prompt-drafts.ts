import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import {
  cursorCollapsesPaste,
  isHeldAgentPromptDraft
} from '#shared/agent-launch/startup/agent-prompt-injection'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import {
  readAgentComposerDraftFromScreen,
  readRecognizedAgentComposerDraftFromContext,
  verifyDeferredPointerOnProviderScreen
} from './agent-composer-draft-reader'
import type { DeferredPointerComposerState } from './agent-composer-draft-reader'
import { readCursorAgentPasteDraft } from '#shared/terminal/input/cursor-agent-composer-draft'
import type { TerminalScreens } from '../output/terminal-screens'
import type { AntigravityMailGuard } from '../wait/antigravity-mail-guard'

export type HeldPromptDraftsHost = {
  getPaneAgent(ptyId: string): TerminalAgent | null
  getPtyAgent(ptyId: string): TerminalAgent | null
  prefersProvider(ptyId: string): boolean
  getOutputSequence(ptyId: string): number
  readWaitScreen(ptyId: string): Promise<RuntimeVisibleTerminalState | null | undefined>
}

/** Reads whether an agent's composer still shows the text Orca pasted into it. */
export class HeldPromptDrafts {
  constructor(
    private readonly host: HeldPromptDraftsHost,
    private readonly screens: TerminalScreens,
    private readonly mailGuard: AntigravityMailGuard
  ) {}

  /** Whether Cursor may hold `prompt` unsent: it drops only an Enter it reads along with the paste,
   *  so its chip already on screen means Enter came after. Call in Enter's event-loop turn, before
   *  the PTY can answer it. */
  mayCursorHoldPaste(ptyId: string, prompt: string | undefined): boolean {
    if (prompt === undefined || !cursorCollapsesPaste(prompt)) {
      return false
    }
    const draft = readCursorAgentPasteDraft(this.screens.readRuled(ptyId)?.lines ?? [])
    return !isHeldAgentPromptDraft(draft ?? undefined, prompt, 0)
  }

  /** Fail-closed synchronous check run after prepareScreenBeforeEnter on deferred mail Enters. */
  verifyDeferredMailPointer(ptyId: string, pointer: string): DeferredPointerComposerState {
    const agent = this.host.getPaneAgent(ptyId) ?? this.host.getPtyAgent(ptyId)
    const isAntigravity = agent === 'antigravity' || this.mailGuard.isTarget(ptyId)
    if (this.host.prefersProvider(ptyId)) {
      return verifyDeferredPointerOnProviderScreen(
        this.screens.currentProviderFrame(ptyId),
        pointer,
        agent,
        isAntigravity
      )
    }
    const state = this.screens.wholeModel(ptyId)
    if (
      !state ||
      state.unrepaintedReflowGrid !== undefined ||
      state.outputSequence < this.host.getOutputSequence(ptyId) ||
      state.emulator.isSynchronizedOutput
    ) {
      return 'unreadable'
    }
    const context = state.emulator.getCursorLineContext()
    const draft = readRecognizedAgentComposerDraftFromContext(context, agent, isAntigravity)
    if (draft === null) {
      // Unrecognised composers (cursor/droid/amp, or focus-out frames) keep pre-fix Enter instead
      // of releasing into a blind redrive that would double-stage over the first pointer. OMP hides
      // its caret under a selector, which an Enter would answer.
      return isAntigravity || (agent === 'omp' && context?.cursorHidden) ? 'unreadable' : 'matched'
    }
    return isHeldAgentPromptDraft(draft || undefined, pointer, 0) ? 'matched' : 'missing'
  }

  /** The composer's text: undefined when empty, null when the screen could not be read. */
  async read(ptyId: string, agent: TerminalAgent | null): Promise<string | null | undefined> {
    // Why: this read also catches the emulator up to the latest output.
    const screen = await this.host.readWaitScreen(ptyId)
    if (!screen) {
      return null
    }
    return readAgentComposerDraftFromScreen(
      screen,
      this.screens.wholeModel(ptyId)?.emulator.getCursorLineContext() ?? null,
      agent,
      agent === 'antigravity' || this.mailGuard.isTarget(ptyId)
    )
  }
}
