import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import type { selectFreshExplicitAgentStatus } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { OrcaRuntimeWithPluginHookedTerminalInput } from './terminal-plugin-hooked-input'

export abstract class OrcaRuntimeWithHookRestMailDelivery extends OrcaRuntimeWithPluginHookedTerminalInput {
  protected abstract getPtyRecordForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): RuntimePtyWorktreeRecord | null
  abstract getTerminalHandleForPaneKey(paneKey: string): string | null
  protected abstract getFreshExplicitAgentStatusForHandle(
    handle: string,
    ptyId: string
  ): ReturnType<typeof selectFreshExplicitAgentStatus>
  protected abstract deliverPendingMessagesForPty(ptyId: string): void

  protected handleAgentStatusRowChanged(paneKey: string): void {
    this.agentProjections.orchestrationReply.invalidate()
    const pty = this.getPtyRecordForPaneKey(paneKey)
    const handle = pty?.connected ? this.getTerminalHandleForPaneKey(paneKey) : null
    if (!pty || !handle) {
      return
    }
    const explicit = this.getFreshExplicitAgentStatusForHandle(handle, pty.ptyId)
    if (
      explicit &&
      explicit.mainAgentWorkingStartedAt === null &&
      (explicit.status === 'idle' || explicit.status === 'working')
    ) {
      this.deliverPendingMessagesForPty(pty.ptyId)
    }
  }
}
