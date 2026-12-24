import type { RuntimeTerminalInteractiveWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { TerminalInteractiveWaits } from './terminal-interactive-wait'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import {
  OrcaRuntimeWithResolveAuthoritativeTerminalWaitPermission,
  type TerminalInteractiveWaitEvidence
} from './terminal-wait-permission'

export abstract class OrcaRuntimeWithTitlelessPaneAgentIdentity extends OrcaRuntimeWithResolveAuthoritativeTerminalWaitPermission {
  private readonly interactiveWaits = new TerminalInteractiveWaits({
    getPtyId: (handle) => this.getTerminalAgentStatusPtyId(handle),
    readEvidence: (handle, ptyId) => this.readTerminalInteractiveWaitEvidence(handle, ptyId),
    getAgentStatus: (handle) => this.getTerminalAgentStatus(handle)
  })

  getTerminalInteractiveWait(
    handle: string
  ): Promise<RuntimeTerminalInteractiveWait | null | undefined> {
    return this.interactiveWaits.read(handle)
  }

  /** A hand-typed agent's startup dialogs emit no title, so no title transition asked which process owns the pane. */
  protected override readTerminalInteractiveWaitEvidence(
    handle: string,
    ptyId: string
  ): TerminalInteractiveWaitEvidence | Promise<TerminalInteractiveWaitEvidence | undefined> {
    // Only an unowned, untitled pane showing a dialog earns a foreground read; others answer synchronously.
    const identity = this.ptyForegroundAgent.identifyUnowned(ptyId, () => {
      const { terminal } = this.getTerminalWaitPermissionInputs(handle, ptyId)
      return (
        terminal.titleStatus === null &&
        detectTerminalWaitBlockedReason(
          this.readLiveTerminalScreenLines(ptyId)?.join('\n') ?? terminal.waitText
        ) !== null
      )
    })
    if (!identity) {
      return super.readTerminalInteractiveWaitEvidence(handle, ptyId)
    }
    // A timed-out scan cannot rule out a dialog, so it answers unknown rather than none.
    return identity.then((agent) =>
      agent === undefined || this.getTerminalAgentStatusPtyId(handle) !== ptyId
        ? undefined
        : super.readTerminalInteractiveWaitEvidence(handle, ptyId, agent)
    )
  }
}
