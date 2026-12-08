import { OrcaRuntimeWithTeammateWorkspaceFrame } from '../person/teammate-workspace-frame'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { StructuredConversationLabelChanges } from './structured-conversation-label-changes'
import { retitleStructuredConversationTabs } from './structured-conversation-tab-title'
import {
  savedWorkspaceCatalog,
  savedWorkspaceRoutingCatalog
} from '../../../persistence/profile-save-domains'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { structuredChatDisplayName } from '../../../../shared/agent-session/view/structured-chat-row-name'
import { agentSessionRecordShownNameIn } from '../../agent-session/records/agent-session-record-shown-name'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'

export abstract class OrcaRuntimeWithSavedConversationTitlePublication extends OrcaRuntimeWithTeammateWorkspaceFrame {
  private labelChangesTracker?: StructuredConversationLabelChanges
  private titleRoutesDirty = false
  private titleWorktrees?: WeakRef<object>
  private titleNameStore = getStructuredAgentSessionHost()?.deps?.store ?? null

  private get labelChanges(): StructuredConversationLabelChanges {
    return (this.labelChangesTracker ??= new StructuredConversationLabelChanges(
      this.store,
      (workspaceId) => this.tryGetWorkspaceSessionHostIdForWorktree(workspaceId)
    ))
  }

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithTeammateWorkspaceFrame>) {
    super(...args)
    const worktrees = ORCA_LAYOUT_OWNER_IS_MAIN ? this.resolvedWorktrees.peek()?.worktrees : null
    if (worktrees) {
      this.titleWorktrees = new WeakRef(worktrees)
    }
    this.store?.onStateWritten?.((domains, options) => {
      if (
        ORCA_LAYOUT_OWNER_IS_MAIN
          ? savedWorkspaceRoutingCatalog(domains, options)
          : savedWorkspaceCatalog(domains)
      ) {
        this.titleRoutesDirty = true
      }
    })
    // Desktop chat renames reach main through saved window sessions only.
    this.store?.onWorkspaceSessionWritten?.((hostId, workspaces, refs) =>
      this.refreshSavedConversationTitles(hostId, workspaces, refs)
    )
  }

  override storeMobileSessionSnapshot(
    workspaceId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    projectedOrder?: MainSessionTabRows
  ): RuntimeMobileSessionTabsSnapshot {
    const stored = super.storeMobileSessionSnapshot(workspaceId, snapshot, projectedOrder)
    if (stored.tabs.some((tab) => tab.type === 'agent-session')) {
      this.labelChanges.seed(workspaceId)
    } else {
      this.labelChanges.forget(workspaceId)
    }
    return stored
  }

  protected override notifyMobileSessionTabsRemoved(workspaceId: string): void {
    this.labelChanges.forget(workspaceId)
    super.notifyMobileSessionTabsRemoved(workspaceId)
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
    const worktrees = ORCA_LAYOUT_OWNER_IS_MAIN ? this.resolvedWorktrees.peek()?.worktrees : null
    const routesDirty =
      this.titleRoutesDirty || (this.titleWorktrees?.deref() ?? null) !== (worktrees ?? null)
    this.titleRoutesDirty = false
    this.titleWorktrees = worktrees ? new WeakRef(worktrees) : undefined
    const changes = this.labelChanges.reconcile(hostId, routesDirty, workspaces, refs)
    if (sourceChanged) {
      for (const [workspaceId, snapshot] of this.mobileSessionTabsByWorktree) {
        const aliases = this.labelChanges.aliasesFor(workspaceId)
        const changed = changes.get(workspaceId) ?? new Map<string, string | null>()
        for (const tab of snapshot.tabs) {
          if (tab.type === 'agent-session') {
            // Initial store attachment adds no title facts for chats absent from the store.
            if (
              ORCA_LAYOUT_OWNER_IS_MAIN &&
              previousStore === null &&
              !nameStore?.getConversation(tab.sessionId)
            ) {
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
      const snapshot = this.mobileSessionTabsByWorktree.get(workspaceId)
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
        this.storeMobileSessionSnapshot(workspaceId, next)
        publications.push(workspaceId)
      }
    }
    // Commit all title inputs before synchronous subscribers can write another session.
    for (const workspaceId of publications) {
      const snapshot = this.mobileSessionTabsByWorktree.get(workspaceId)
      if (snapshot) {
        this.emitMobileSessionTabsSnapshot(snapshot)
      }
    }
  }
}
