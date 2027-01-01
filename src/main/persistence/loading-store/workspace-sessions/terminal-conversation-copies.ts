import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { isAgentCopyId } from '#shared/agent-launch/catalog/agent-copy-id'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

function keyFor(target: HostWorktreeTarget, agent: string, sessionId: string): string {
  // Both OpenCode versions can adopt the same History row.
  return JSON.stringify([target.hostId, agent === 'opencode2' ? 'opencode' : agent, sessionId])
}

/** A terminal's History row outlives both its pane and the process that reported it. */
export class TerminalConversationCopies {
  constructor(
    private readonly runtime: Pick<StoreRuntimeState, 'state'>,
    private readonly scheduling: Pick<WriteSchedulingOperations, 'scheduleSave'>
  ) {}

  get(target: HostWorktreeTarget, agent: string, sessionId: string): string | undefined {
    const id =
      this.runtime.state.terminalConversationCopies?.[target.id]?.[keyFor(target, agent, sessionId)]
    return isAgentCopyId(id) ? id : undefined
  }

  remember(
    target: HostWorktreeTarget,
    agent: string,
    sessionId: string,
    copy: string | undefined
  ): void {
    const { state } = this.runtime
    const current = state.terminalConversationCopies?.[target.id]
    if (!copy && !current) {
      return
    }
    const key = keyFor(target, agent, sessionId)
    if (current?.[key] === copy) {
      return
    }
    const next = { ...current }
    if (copy) {
      next[key] = copy
    } else {
      delete next[key]
    }
    state.terminalConversationCopies = { ...state.terminalConversationCopies, [target.id]: next }
    this.scheduling.scheduleSave(['terminalConversationCopies'])
  }
}
