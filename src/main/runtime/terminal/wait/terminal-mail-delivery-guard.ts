import { OrcaRuntimeWithAgentPromptRequestCorrelation } from '../input/orca-runtime-agent-prompt-request-correlation'
import { isPtyActivelyTyping, type PtyDeliveryHold } from './terminal-delivery-hold'

export abstract class TerminalMailDeliveryGuard extends OrcaRuntimeWithAgentPromptRequestCorrelation {
  protected hasOpenApproval(_paneKey?: string): boolean {
    return false
  }

  protected hasOpenApprovalForPty(ptyId: string): boolean {
    if (!this.hasOpenApproval()) {
      return false
    }
    for (const paneKey of this.collectPaneKeysForPty(ptyId)) {
      if (this.hasOpenApproval(paneKey)) {
        return true
      }
    }
    const ptyPaneKey = this.paneOfPty(this.ptysById.get(ptyId)).paneKey
    return Boolean(ptyPaneKey && this.hasOpenApproval(ptyPaneKey))
  }

  protected isPtyAwaitingUserInput(ptyId: string): boolean {
    return (
      this.hasOpenApprovalForPty(ptyId) ||
      this.isClaudeDialogHoldingPty(ptyId) ||
      this.isAntigravityAwaitingUserInput(ptyId)
    )
  }

  /** Single-pass delivery input hold: O(1) approval hold, Claude dialog, or fail-closed agy signal/screen. */
  protected readPtyDeliveryInputHold(ptyId: string): Exclude<PtyDeliveryHold, 'draft'> {
    return this.hasOpenApprovalForPty(ptyId) || this.isClaudeDialogHoldingPty(ptyId)
      ? 'prompt'
      : this.readAntigravityDeliveryScreenHold(ptyId)
  }

  protected isPtyBlockedForMailDelivery(ptyId: string): boolean {
    return (
      this.readPtyDeliveryInputHold(ptyId) !== null ||
      (this.getPaneAgentForTuiIdle(ptyId) === 'claude' && !this.readCurrentTrustedScreen(ptyId))
    )
  }

  protected canResumeDeferredMailEnter(ptyId: string): boolean {
    // A retry must reach screen catch-up. The deferred composer check still requires a readable frame.
    return (
      this.readPtyDeliveryInputHold(ptyId) === null &&
      !isPtyActivelyTyping(this.terminalRunFacts, ptyId)
    )
  }

  protected async preparePtyScreenBeforeEnter(
    ptyId: string,
    options?: { deferred?: boolean }
  ): Promise<void> {
    if (
      !this.isPtyAwaitingUserInput(ptyId) &&
      (options?.deferred === true ||
        this.isAntigravityMailGuardTarget(ptyId) ||
        this.getPaneAgentForTuiIdle(ptyId) === 'claude')
    ) {
      await this.catchUpTrustedScreen(ptyId)
    }
  }
}
