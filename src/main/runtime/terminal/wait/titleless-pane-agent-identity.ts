import type { RuntimeTerminalInteractiveWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { ExactWorkerProviderSession } from '../../../../shared/orchestration/workers/orchestration-worker-output'
import { WorkerTerminalProviderSession } from '../../orchestration/workers/transcripts/worker-terminal-provider-session'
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

  private readonly workerProviderSession = new WorkerTerminalProviderSession({
    getPaneKey: (handle) => this.getTerminalPaneKey(handle),
    getProcessIncarnation: (handle) => this.getTerminalProcessIncarnation(handle),
    getPtyId: (handle) => this.getTerminalAgentStatusPtyId(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getWslDistro: (ptyId) => this.wslDistroByPtyId.get(ptyId),
    getPaneStatuses: (paneKey) => this.publicPaneStatusFn?.(paneKey) ?? []
  })

  getTerminalInteractiveWait(
    handle: string
  ): Promise<RuntimeTerminalInteractiveWait | null | undefined> {
    return this.interactiveWaits.read(handle)
  }

  getExactWorkerProviderSession(
    handle: string,
    observedAfter: number
  ): ExactWorkerProviderSession | null {
    return this.workerProviderSession.getExact(handle, observedAfter)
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
