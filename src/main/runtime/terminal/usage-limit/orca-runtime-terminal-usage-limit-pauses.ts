import { OrcaRuntimeWithAgentTransitions } from '../../construction/orca-runtime-agent-transitions'
import type { AgentStatusStoreView } from '../../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { attachTerminalUsageLimitPauses } from './terminal-usage-limit-pauses'

/** Worker accounts (#9496): pinned worktrees' Claude terminals wait at a usage limit for their own account. */
export abstract class OrcaRuntimeWithTerminalUsageLimitPauses extends OrcaRuntimeWithAgentTransitions {
  override attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    const detach = super.attachAgentStatusStore(store)
    const detachPauses = attachTerminalUsageLimitPauses(store, {
      getTerminalHandleForPaneKey: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
      sendTerminalAgentPrompt: (handle, prompt, options) =>
        this.sendTerminalAgentPrompt(handle, prompt, options),
      readSettings: () => this.requireStore().getSettings(),
      usageRateLimits: () => this.accounts.usageRateLimits()
    })
    return () => {
      detachPauses()
      detach()
    }
  }
}
