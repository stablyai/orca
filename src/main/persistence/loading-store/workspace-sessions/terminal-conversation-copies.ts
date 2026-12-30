import { isAgentCopyId } from '#shared/agent-launch/catalog/agent-copy-id'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

function keyFor(agent: string, sessionId: string): string {
  // Both OpenCode versions can adopt the same History row.
  return JSON.stringify([agent === 'opencode2' ? 'opencode' : agent, sessionId])
}

/** A terminal's History row outlives both its pane and the process that reported it. */
export class TerminalConversationCopies {
  constructor(
    private readonly runtime: Pick<StoreRuntimeState, 'state'>,
    private readonly scheduling: Pick<WriteSchedulingOperations, 'scheduleSave'>
  ) {}

  get(workspaceId: string, agent: string, sessionId: string): string | undefined {
    const id =
      this.runtime.state.terminalConversationCopies?.[workspaceId]?.[keyFor(agent, sessionId)]
    return isAgentCopyId(id) ? id : undefined
  }

  remember(workspaceId: string, agent: string, sessionId: string, copy: string | undefined): void {
    const { state } = this.runtime
    const current = state.terminalConversationCopies?.[workspaceId]
    if (!copy && !current) {
      return
    }
    const key = keyFor(agent, sessionId)
    if (current?.[key] === copy) {
      return
    }
    const next = { ...current }
    if (copy) {
      next[key] = copy
    } else {
      delete next[key]
    }
    state.terminalConversationCopies = { ...state.terminalConversationCopies, [workspaceId]: next }
    this.scheduling.scheduleSave(['terminalConversationCopies'])
  }
}
