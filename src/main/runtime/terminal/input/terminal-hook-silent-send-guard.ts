import { selectLatestAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { hookSilentPaneSendState } from '../../../../shared/agent-status/approval/hook-silent-approval-agents'
import { recognizeAgentProcess } from '../../../../shared/agent-status/process/agent-process-recognition'
import { resolveTerminalTitleAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'

export type HookSilentSendGuardHost = {
  getPtyId(handle: string): string
  getForegroundProcess(ptyId: string): Promise<string | null | undefined>
  getPaneKey(handle: string): string | null
  getHandlesForPty(ptyId: string): readonly string[]
  getHookRows(paneKey: string, handle: string): readonly AgentStatusIpcPayload[]
  getPaneAgent(ptyId: string): TerminalAgent | null
  getTitle(handle: string, ptyId: string): string | null
}

/** Holds a send to an agent that asks for approval without telling its hooks. */
export class HookSilentSendGuard {
  constructor(private readonly host: HookSilentSendGuardHost) {}

  /** An agent whose hooks hide approvals may be in one unless its own latest report ended the turn; no report proves nothing. */
  async isApprovalUnseen(handle: string): Promise<boolean> {
    const ptyId = this.host.getPtyId(handle)
    const foreground = await this.host.getForegroundProcess(ptyId)
    const paneKey = this.host.getPaneKey(handle)
    const row = selectLatestAgentStatusRow({
      handles: new Set([handle, ...this.host.getHandlesForPty(ptyId)]),
      paneKey,
      hookRows: this.host.getHookRows(paneKey ?? '', handle)
    })
    // Every identity counts: launch identity can outlive its agent, and a wrapper such as node hides the foreground one.
    return (
      hookSilentPaneSendState(row, [
        recognizeAgentProcess(foreground)?.agent,
        this.host.getPaneAgent(ptyId),
        resolveTerminalTitleAgentType(this.host.getTitle(handle, ptyId) ?? '')
      ]) === 'unproven'
    )
  }
}
