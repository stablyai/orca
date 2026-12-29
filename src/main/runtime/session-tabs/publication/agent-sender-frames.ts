import type { AgentSenderRevision } from '#shared/orchestration/mailbox/agent-sender-associations'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeAgentSenderAssociations } from '../../agent-senders/runtime-agent-sender-associations'
import { toWireTabList } from '../person/person-workspace-target'
import { emptySessionTabsFrame } from './empty-session-tabs-frame'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'

export type AgentSenderFramesHost = {
  readonly senders: RuntimeAgentSenderAssociations
  readonly listeners: MobileSessionTabListeners
  /** A window applying graph replies reads senders too, without listening to any tab list. */
  windowReadsSenders(): boolean
  listedWorktreeIds(): Iterable<string>
  touchHostTabList(worktreeId: string): void
}

/** Puts which agents may message a workspace on its frames, and frees that history once nobody reads it. */
export class AgentSenderFrames {
  constructor(private readonly host: AgentSenderFramesHost) {}

  get senders(): RuntimeAgentSenderAssociations {
    return this.host.senders
  }

  graphReply(
    base: AgentSenderRevision | undefined
  ): ReturnType<RuntimeAgentSenderAssociations['buildForGraph']> {
    try {
      return this.host.senders.buildForGraph(base)
    } finally {
      this.releaseHistoryIfUnobserved()
    }
  }

  withSenders(result: RuntimeMobileSessionTabsResult): RuntimeMobileSessionTabsResult {
    try {
      return {
        ...result,
        agentSenderAssociations: this.host.senders.buildForFrame(result.worktree)
      }
    } finally {
      this.releaseHistoryIfUnobserved()
    }
  }

  emptyFrame(
    worktreeId: string,
    publishedEpoch: number | null,
    includeAgentSenders = true
  ): RuntimeMobileSessionTabsResult {
    const empty = emptySessionTabsFrame(worktreeId, publishedEpoch)
    return includeAgentSenders ? this.withSenders(empty) : empty
  }

  // Releasing after each graph reply rebuilt history cold every time.
  releaseHistoryIfUnobserved(): void {
    if (!this.host.windowReadsSenders() && this.host.listeners.size === 0) {
      this.host.senders.releaseDerivedHistory()
    }
  }

  /** Republish only worktrees whose sender scope differs from the one their last frame carried. */
  async refreshAssociations(): Promise<void> {
    const { senders, listeners } = this.host
    const selected = listeners.select()
    if (selected.length === 0) {
      return
    }
    await senders.withPreparedPublication(() => {
      for (const worktreeId of senders.changedScopes(this.host.listedWorktreeIds())) {
        // A teammate's own workspace is listened to as their Home, by their devices.
        const wire = toWireTabList({ worktree: worktreeId })
        const heard = listeners.select(wire.frame.worktree, undefined, selected, wire.list)
        if (heard.length > 0) {
          // Sender scope is carried by the host's snapshot frames alone.
          this.host.touchHostTabList(worktreeId)
        }
      }
    })
  }
}
