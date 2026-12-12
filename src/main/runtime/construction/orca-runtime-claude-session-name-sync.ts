// The runtime layer that keeps a Claude tab's name and its Claude session name in sync.
import type { ClaudeTerminalEvidence } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-terminal-interrupt'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import type { AgentStatusStoreView } from '../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { OrcaRuntimeWithAgentQuestions } from './orca-runtime-agent-questions'
import { createRuntimeClaudeSessionNameSync } from './runtime-claude-session-name-sync'

export abstract class OrcaRuntimeWithClaudeSessionNameSync extends OrcaRuntimeWithAgentQuestions {
  private readonly claudeSessionNames = createRuntimeClaudeSessionNameSync(this, this.store)

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithAgentQuestions>) {
    super(...args)
    this.agentTransitions.subscribe((change) => {
      if (change.kind === 'moved') {
        this.claudeSessionNames.observeTurnChange(change.paneKey)
      }
    })
  }

  /** A tab named in the window: its Claude pane takes the name as its session name. */
  syncClaudeSessionNameForTab(tabId: string, title: string | null): void {
    this.claudeSessionNames.tabRenamed(tabId, title)
  }

  override async renameTerminal(handle: string, title: string | null) {
    // When main owns the layout, renameTerminalInMainLayout runs applyLayoutCommand, which already syncs.
    const main = ORCA_LAYOUT_OWNER_IS_MAIN
      ? await this.renameTerminalInMainLayout(handle, title)
      : null
    if (main) {
      return main
    }
    const rename = await super.renameTerminal(handle, title)
    if (rename.tabId) {
      this.claudeSessionNames.tabRenamed(rename.tabId, rename.title)
    }
    return rename
  }

  override observeClaudeTerminalEvidence(ptyId: string, ev: ClaudeTerminalEvidence): void {
    super.observeClaudeTerminalEvidence(ptyId, ev)
    if (this.ptysById.get(ptyId)?.connectionId) {
      return
    }
    if (ev.kind === 'title') {
      for (const pane of this.collectPaneKeysForPty(ptyId)) {
        this.claudeSessionNames.observeTitle(pane, ev.title)
      }
    } else if (ev.kind === 'reset') {
      for (const pane of this.collectPaneKeysForPty(ptyId)) {
        this.claudeSessionNames.resetPane(pane)
      }
    }
  }

  override attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    const detachParent = super.attachAgentStatusStore(store)
    const detachResets = store.subscribeStatusRowMutations(({ before, after }) => {
      if (before && !after) {
        this.claudeSessionNames.resetPane(before.paneKey)
      }
    })
    return () => {
      detachResets()
      detachParent()
    }
  }
}
