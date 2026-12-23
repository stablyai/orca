import { AgentPromptPendingInputError } from './agent-prompt-pending-input-error'
import { waitForAgentPromptPromise } from './agent-prompt-signals'
import { readAgentComposerTypedDraft } from './agent-composer-draft-reader'
import { OrcaRuntimeWithAgentPromptWriteGuards } from './terminal-agent-prompt-guards'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'

const COMPOSER_READ_RETRIES = 2

export abstract class OrcaRuntimeWithPendingComposerInputGuard extends OrcaRuntimeWithAgentPromptWriteGuards {
  /** Refuses a paste whose Enter would submit someone's unsent draft along with the prompt (#16289). */
  protected async assertComposerHoldsNoOtherDraft(
    ptyId: string,
    prompt: string | undefined,
    signal: AbortSignal
  ): Promise<void> {
    const draft = await waitForAgentPromptPromise(this.readCaughtUpComposerDraft(ptyId), signal)
    if (draft !== null && !isHeldAgentPromptDraft(draft, prompt ?? '', 0)) {
      throw new AgentPromptPendingInputError(draft)
    }
  }

  private async readCaughtUpComposerDraft(ptyId: string): Promise<string | null> {
    // Null means output arrived during the read, perhaps the draft's own echo: read it again.
    for (let retry = 0; retry <= COMPOSER_READ_RETRIES; retry += 1) {
      // Why only the live model: a provider frame's draft can be the agent's dim suggestion (#38015).
      if (!this.readWholeScreenModel(ptyId)) {
        return null
      }
      const screen = await this.readCurrentTerminalWaitScreen(ptyId)
      const state = this.readWholeScreenModel(ptyId)
      if (!screen || !state) {
        continue
      }
      if (state.unrepaintedReflowGrid !== undefined || state.emulator.isSynchronizedOutput) {
        return null
      }
      // Why foreground first: the launch agent is stale once another agent runs in the pane.
      const agent = this.ptysById.get(ptyId)?.foregroundAgent ?? this.getPtyAgent(ptyId)
      return readAgentComposerTypedDraft(state.emulator.getCursorLineContext(), agent)
    }
    return null
  }
}
