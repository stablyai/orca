import { hookAuthority } from '../../agent-state-rules/agent-state-rules-engine'
import {
  getDisplayPromptLifecycle,
  mapExplicitAgentStateToRuntimeTerminalStatus
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { agentComposerProvablyOccupied } from './occupied-agent-composer'
import { OrcaRuntimeWithAgentPromptWriteGuards } from './terminal-agent-prompt-guards'
import { isCurrentFirstPartyReport } from './terminal-command-paint-record'

export type TerminalPersonHold = 'agent-interactive-prompt' | 'agent-unexpected-composer-text'

export abstract class OrcaRuntimeWithTerminalPersonHold extends OrcaRuntimeWithAgentPromptWriteGuards {
  /** What only a person can clear that a prompt typed now would land in, however long it has been
   *  there: a question the agent reported, or the unsent text `refuseComposerDraft` refuses. */
  async readTerminalPersonHold(handle: string): Promise<TerminalPersonHold | null> {
    const ptyId = this.getTerminalAgentStatusPtyId(handle)
    if (this.hasUnansweredQuestion(handle, ptyId)) {
      return 'agent-interactive-prompt'
    }
    // Why not a provider's screen: the write never refuses on one, and each read is a round trip.
    if (!this.providerSnapshotPreferredPtys.has(ptyId)) {
      await this.catchUpTrustedScreen(ptyId)
    }
    return !this.composerHoldsOwnMailNotice(ptyId) &&
      agentComposerProvablyOccupied(
        this.readWholeScreenModel(ptyId),
        this.getPtyOutputSequence(ptyId),
        this.getMailRecipientAgent(ptyId)
      )
      ? 'agent-unexpected-composer-text'
      : null
  }

  /** Only something newer from the pane answers a question; its report going stale does not. */
  private hasUnansweredQuestion(handle: string, ptyId: string): boolean {
    const hook = this.getFreshExplicitAgentStatusForPty(handle, ptyId, { ignoreStaleness: true })
    const pty = this.ptysById.get(ptyId)
    const report = pty?.lastExplicitAgentStatus
    const printed =
      report && isCurrentFirstPartyReport(pty, report)
        ? {
            status: mapExplicitAgentStateToRuntimeTerminalStatus(report.state),
            updatedAt: report.updatedAt
          }
        : null
    const latest =
      hook && printed && printed.updatedAt > hook.updatedAt ? printed : (hook ?? printed)
    if (latest?.status !== 'permission') {
      return false
    }
    // Why: agents that print or fully report their turns say when a question ends, and may retitle under it.
    if (
      printed?.status === 'permission' ||
      hookAuthority(this.getPaneAgentForTuiIdle(ptyId)) === 'authoritative'
    ) {
      return true
    }
    const title = getDisplayPromptLifecycle(
      this.agentPromptLifecycleByPtyId.get(ptyId),
      this.getPtyTitleDisplayClear(ptyId)
    )
    return !title?.status || title.status === 'permission' || title.updatedAt <= latest.updatedAt
  }
}
