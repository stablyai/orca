import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { StructuredConversationLabelChanges } from './structured-conversation-label-changes'
import { retitleStructuredConversationTabs } from './structured-conversation-tab-title'
import { savedWorkspaceRoutingCatalog } from '../../../persistence/profile-save-domains'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredChatDisplayName } from '../../../../shared/agent-session/view/structured-chat-row-name'
import { agentSessionRecordShownNameIn } from '../../agent-session/records/agent-session-record-shown-name'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'

export type SavedConversationTitlePublisherHost = {
  getStore(): RuntimeStore | null
  tryGetHostId(workspaceId: string): WorkspaceSessionPartitionId | null
  peekWorktrees(): readonly ResolvedWorktree[] | undefined
  getSnapshots(): ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
  storeSnapshot(workspaceId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
  emitSnapshot(snapshot: RuntimeMobileSessionTabsSnapshot): void
}

/** Republishes stored chat tabs whose saved title a window or the conversation store changed. */
export class SavedConversationTitlePublisher {
  private labelChangesTracker?: StructuredConversationLabelChanges
  private titleRoutesDirty = false
  private titleWorktrees?: WeakRef<object>
  private titleNameStore = getStructuredAgentSessionHost()?.deps?.store ?? null

  private get labelChanges(): StructuredConversationLabelChanges {
    return (this.labelChangesTracker ??= new StructuredConversationLabelChanges(
      this.host.getStore(),
      (workspaceId) => this.host.tryGetHostId(workspaceId)
    ))
  }

  constructor(private readonly host: SavedConversationTitlePublisherHost) {
    const worktrees = this.host.peekWorktrees()
    if (worktrees) {
      this.titleWorktrees = new WeakRef(worktrees)
    }
    this.host.getStore()?.onStateWritten?.((domains, options) => {
      if (savedWorkspaceRoutingCatalog(domains, options)) {
        this.titleRoutesDirty = true
      }
    })
    // Desktop chat renames reach main through saved window sessions only.
    this.host
      .getStore()
      ?.onWorkspaceSessionWritten?.((hostId, workspaces, refs) =>
        this.refreshSavedConversationTitles(hostId, workspaces, refs)
      )
  }

  snapshotStored(workspaceId: string, stored: RuntimeMobileSessionTabsSnapshot): void {
    if (stored.tabs.some((tab) => tab.type === 'agent-session')) {
      this.labelChanges.seed(workspaceId)
    } else {
      this.labelChanges.forget(workspaceId)
    }
  }

  forgetWorkspace(workspaceId: string): void {
    this.labelChanges.forget(workspaceId)
  }

  private refreshSavedConversationTitles(
    hostId: WorkspaceSessionPartitionId | null,
    workspaces?: ReadonlySet<string>,
    refs?: ReadonlySet<string>
  ): void {
    const previousStore = this.titleNameStore
    const nameStore = getStructuredAgentSessionHost()?.deps?.store ?? null
    const sourceChanged = nameStore !== previousStore
    this.titleNameStore = nameStore
    const worktrees = this.host.peekWorktrees()
    const routesDirty =
      this.titleRoutesDirty || (this.titleWorktrees?.deref() ?? null) !== (worktrees ?? null)
    this.titleRoutesDirty = false
    this.titleWorktrees = worktrees ? new WeakRef(worktrees) : undefined
    const changes = this.labelChanges.reconcile(hostId, routesDirty, workspaces, refs)
    if (sourceChanged) {
      for (const [workspaceId, snapshot] of this.host.getSnapshots()) {
        const aliases = this.labelChanges.aliasesFor(workspaceId)
        const changed = changes.get(workspaceId) ?? new Map<string, string | null>()
        for (const tab of snapshot.tabs) {
          if (tab.type === 'agent-session') {
            // Initial store attachment adds no title facts for chats absent from the store.
            if (previousStore === null && !nameStore?.getConversation(tab.sessionId)) {
              continue
            }
            changed.set(tab.sessionId, aliases?.get(tab.sessionId) ?? null)
          }
        }
        if (changed.size > 0) {
          changes.set(workspaceId, changed)
        }
      }
    }
    const publications: string[] = []
    for (const [workspaceId, aliases] of changes) {
      const snapshot = this.host.getSnapshots().get(workspaceId)
      if (!snapshot) {
        continue
      }
      const names = new Map<string, string | null>()
      for (const [sessionId, alias] of aliases) {
        const record = nameStore?.getConversation(sessionId)
        const name = agentSessionRecordShownNameIn(nameStore, record, workspaceId)
        names.set(
          sessionId,
          structuredChatDisplayName(alias, name, '', record?.conversationNameSource) || null
        )
      }
      const next = retitleStructuredConversationTabs(
        snapshot,
        names,
        (sessionId) => !!nameStore?.getConversation(sessionId)?.forkedFrom
      )
      if (next) {
        this.host.storeSnapshot(workspaceId, next)
        publications.push(workspaceId)
      }
    }
    // Commit all title inputs before synchronous subscribers can write another session.
    for (const workspaceId of publications) {
      const snapshot = this.host.getSnapshots().get(workspaceId)
      if (snapshot) {
        this.host.emitSnapshot(snapshot)
      }
    }
  }
}
