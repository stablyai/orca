import { getRepoHostIdentityForParts } from '../../../../shared/repository/repo-host-identity'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { resolveWorktreeHostRouting } from '../catalog/worktree-launch-host-repo'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeWithStructuredAgentSessionHost } from './workspace-structured-agent-host'

import type { RuntimeWorktreePsResult } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { ResolvedWorktreeSnapshot } from '../catalog/runtime-resolved-worktree-cache'
import type { Repo } from '../../../../shared/repository/repo-types'
import { scheduleMissingRepoGitRemoteIdentityEnrichment } from '../../../workspaces/catalog/lazy-repo-git-enrichment'
import { buildWorktreeListingPage } from '../catalog/worktree-listing-host-scope'
import {
  runtimeHiddenHostIds,
  runtimeHiddenRepos,
  runtimeVisibleRepos,
  withoutHiddenHosts
} from '../catalog/runtime-visible-catalog'
import { isWorkspaceNotificationMuted } from '../../push/notifications/workspace-notification-mute'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import { worktreePsView } from './worktree-ps-viewer'

export abstract class OrcaRuntimeWithGetWorktreePs extends OrcaRuntimeWithStructuredAgentSessionHost {
  /** The task each pane was dispatched, by pane key, as `worktree.ps` rows title it. */
  listAgentTasksByPaneKey = () => this.agentOrchestrationByPaneKey() ?? {}

  async getWorktreePs(
    limit = 200,
    sourceDefaultsSupported = true,
    includeAgentWait = false,
    worktreeId?: string,
    {
      viewer = 'owner',
      includeSidebarHidden = false
    }: {
      /** Whose terminals it counts: the owner's, and for a teammate their own too, in its Home's row. */
      viewer?: TabPerson
      /** Agent inventories keep worktrees the sidebar hides: hiding one never stops its agents. */
      includeSidebarHidden?: boolean
    } = {}
  ): Promise<RuntimeWorktreePsResult> {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error('invalid_limit')
    }
    const { worktrees: resolvedWorktrees, platformByRepoId } = this.visibleResolvedWorktreeSnapshot(
      await this.listResolvedWorktreeSnapshot(),
      sourceDefaultsSupported,
      includeSidebarHidden
    )
    const freshPtyLiveness = await this.refreshPtyWorktreeRecordsFromController(resolvedWorktrees)
    const [
      { collectRuntimeWorktreeAgentSources },
      { buildRuntimeWorktreePsSummaries },
      { applyRuntimeWorktreePsSessionActivity, applyRuntimeWorktreePsTerminalActivity },
      { applyRuntimeWorktreePsUnverifiableTerminals },
      { attachRuntimeWorktreeAgentRows },
      { attachRuntimeWorktreeAgentRowWaits },
      { compareWorktreePs }
    ] = await Promise.all([
      import('./runtime-worktree-agent-sources'),
      import('./runtime-worktree-ps-summaries'),
      import('./runtime-worktree-ps-activity'),
      import('./runtime-worktree-ps-unverifiable-terminals'),
      import('./runtime-worktree-agent-rows'),
      import('./runtime-worktree-agent-row-waits'),
      import('./runtime-worktree-status-projection')
    ])
    const summaries = buildRuntimeWorktreePsSummaries({
      store: this.store,
      resolvedWorktrees,
      platformByRepoId,
      worktreeId
    })
    const ptysById = this.ptysVisibleTo(viewer)
    const getSummary = worktreePsView(viewer, summaries, platformByRepoId)
    const session = this.store?.getWorkspaceSession?.()
    const readStructuredSummary = getStructuredAgentSessionHost()?.readStatusSummary
    const countedPtyIds = new Set<string>()
    const terminalTitleEvidenceByRow = applyRuntimeWorktreePsTerminalActivity({
      freshPtyLiveness,
      countedPtyIds,
      leaves: this.leaves.values(),
      ptysById,
      tabs: this.tabs,
      session,
      getPaneKey: (leaf) => this.makeRuntimePaneKey(leaf),
      paneOf: (pty) => this.paneOfPty(pty),
      getTitleDisplayClear: (ptyId) => this.getPtyTitleDisplayClear(ptyId),
      getSummary
    })
    applyRuntimeWorktreePsUnverifiableTerminals({
      countedPtyIds,
      leaves: this.leaves.values(),
      ptysById,
      getLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId),
      getSummary
    })
    const { mirroredWorktreeIdByTabId, connectedPtyEvidence, savedAgentRecords } =
      applyRuntimeWorktreePsSessionActivity({
        store: this.store,
        summaries,
        repoById: new Map((this.store?.getRepos() ?? []).map((repo) => [repo.id, repo])),
        ptysById,
        tabs: this.tabs,
        paneOf: (pty) => this.paneOfPty(pty),
        getTerminalHandlesForPty: (ptyId) => this.getExistingTerminalHandlesForPtyId(ptyId),
        readChatStatus: readStructuredSummary,
        getSummary
      })
    const rowSources = collectRuntimeWorktreeAgentSources({
      mirroredWorktreeIdByTabId,
      connectedPtyEvidence,
      hookSnapshots: this.paneAgentStatuses(undefined, savedAgentRecords),
      readStructuredSummary,
      screenMayHoldDialog: (ptyId) => this.screenMayHoldAgentDialog(ptyId)
    })
    attachRuntimeWorktreeAgentRows({
      summaries,
      terminalTitleEvidenceByRow,
      rowSources,
      orchestrationByPaneKey: this.agentOrchestrationByPaneKey(),
      getSummary,
      conversationName: this.orchestrationSenderNames.agentRowNamer(),
      agentList: this.readAgentListPublication(),
      agentListFallbacks: this.readAgentListFallbacks()
    })

    // Apply per-host pagination so hosts sorting last cannot disappear behind a global cap (#18104).
    const page = buildWorktreeListingPage(
      [...summaries.values()].sort(compareWorktreePs),
      limit,
      withoutHiddenHosts(this.listKnownExecutionHostIds(), runtimeHiddenHostIds(this.store))
    )
    return includeAgentWait ? attachRuntimeWorktreeAgentRowWaits(page, rowSources, this) : page
  }

  /**
   * Match desktop visibility, including imported worktrees, through the worktree.list gate.
   * `includeSidebarHidden` skips only the sidebar filter; hidden repos and ambiguous owners stay out.
   */
  protected visibleResolvedWorktreeSnapshot(
    snapshot: ResolvedWorktreeSnapshot,
    sourceDefaultsSupported = true,
    includeSidebarHidden = false
  ): ResolvedWorktreeSnapshot {
    const visibilitySettings = this.store?.getSettings()
    const sourceMatchersByRepoId = includeSidebarHidden
      ? undefined
      : this.buildRuntimeVisibilitySourceMatchersByRepoId(
          snapshot.worktrees,
          sourceDefaultsSupported,
          visibilitySettings
        )
    const hiddenRepos = runtimeHiddenRepos(this.store)
    const repos = this.store?.getRepos() ?? []
    const repoOwners = createRepoRowExecutionHostLookup(repos)
    return {
      ...snapshot,
      worktrees: snapshot.worktrees.filter((worktree) => {
        const owner = resolveWorktreeHostRouting(repos, worktree, repoOwners)
        if (owner.kind === 'ambiguous' || hiddenRepos.hasWorktree(worktree)) {
          return false
        }
        if (includeSidebarHidden) {
          return true
        }
        return this.isRuntimeWorktreeVisible(
          worktree,
          owner.kind === 'resolved'
            ? sourceMatchersByRepoId?.get(
                getRepoHostIdentityForParts(worktree.repoId, owner.hostId)
              )
            : undefined,
          sourceDefaultsSupported,
          visibilitySettings,
          repoOwners
        )
      })
    }
  }

  /** Exclude retained migration sources from client listings. */
  listVisibleRepos(): Repo[] {
    return runtimeVisibleRepos(this.store)
  }

  enrichMissingRepoGitRemoteIdentities(): void {
    if (!this.store) {
      return
    }
    scheduleMissingRepoGitRemoteIdentityEnrichment(this.store, {
      onChanged: () => {
        this.invalidateResolvedWorktreeCache()
        this.notifyReposChanged()
      }
    })
  }

  isWorkspaceNotificationMuted(workspaceId: string): boolean {
    const store = this.store
    const resolvedWorktrees = this.resolvedWorktrees.peek()?.worktrees ?? null
    return !!store && isWorkspaceNotificationMuted({ store, resolvedWorktrees }, workspaceId)
  }
}
