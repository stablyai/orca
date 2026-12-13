import {
  admitStructuredSessionTabPublication,
  projectStructuredSessionTab,
  type StructuredSessionRawPublicationInput
} from './structured-session-tab-publication'
import {
  collectVisibleLocalStructuredSessions,
  projectVisibleStructuredSessionTabsBatch
} from './structured-session-recovery-tab-projection'
import type { VisibleStructuredSessionRow } from './structured-session-chat-tab-reference'
import { emitStructuredSessionRecovery } from './structured-session-reference-emission'
import { inspectStructuredSessionTerminalProcess } from './structured-session-terminal-process-inspection'
import type { TerminalProcessInspection as PtyProcessInspection } from '../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { OrcaRuntimeWithGetStructuredAgentSessionCreateSupport } from './structured-session-create-support'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { restoredChatTabChanges } from './restored-chat-tab-changes'
import type { PersonChatTabPublication } from '../person/person-session-tab-writes'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { RuntimeRepoSearchRefs } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RepoSearchRefSelectorForm } from '../../../git/refs/resolution/legacy-ref-selectors'
import { REPO_SEARCH_REFS_DEFAULT_LIMIT as DEFAULT_REPO_SEARCH_REFS_LIMIT } from '../../../../shared/git/refs/repo-search-limits'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import {
  getLocalProjectGhExecOptions,
  type LocalProjectGhExecOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  agentLaunchPlatformForScope,
  newWorktreeLaunchScope,
  resolveAgentLaunchRuntime,
  resolveStartupAgentLaunchRuntime
} from '../../terminal/launch/agent-launch-scope-runtime'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import { isReopenedChatTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { windowOwns } from '../person/person-workspace-target'

export abstract class OrcaRuntimeWithRestoreStructuredAgentSessionTabsOnce extends OrcaRuntimeWithGetStructuredAgentSessionCreateSupport {
  protected abstract notifyMobileSessionTabSnapshots(): void
  protected abstract emitChangedMobileSessionTabWorktrees(
    worktreeIds: Iterable<string>,
    delivery?: 'reconciliation',
    desktopChatOnly?: boolean
  ): void
  abstract resolveLocalStructuredSessionSnapshotWorktreeId(worktreeId: string): string
  abstract resolveLocalStructuredSessionSnapshotDestination(worktreeId: string): string | null

  protected async restoreStructuredAgentSessionTabsOnce(): Promise<void> {
    await this.prepareStructuredAgentSessionStartupRestoration()
    await this.reconcileMigratedFolderWorkspaceSessions()
    const host = getStructuredAgentSessionHost()
    if (host?.getPersistedVisibleSessionTabIndex?.().present !== true) {
      await host?.deps?.store?.initializeSessionTabs?.().catch((error: unknown) =>
        host.deps.logger.warn('recording restored chat tabs failed', {
          scope: 'tab-index-seed',
          error
        })
      )
    }
    await host?.seedSessionTabs()
    for (const worktreeId of this.getKnownWorkspaceSessionWorktreeIds()) {
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true
      })
    }
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession()
    const restored = (host?.listSessionTabs() ?? []).flatMap((session) => {
      let sessionId = session.sessionId
      while (sessionId.startsWith('agent-session:')) {
        sessionId = sessionId.slice('agent-session:'.length)
      }
      return [{ ...session, agent: session.agent, sessionId }]
    })
    const changes = restoredChatTabChanges(
      this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.unifiedTabs ?? {},
      host,
      restored,
      (id) => this.hasCurrentLocalStructuredSessionTab(id)
    )
    for (const [worktreeId, worktreeChanges] of changes) {
      await this.changeWindowlessChatTabs(worktreeId, worktreeChanges, (change) =>
        this.passiveStructuredSessionTabChangeEligible(change)
      )
    }
    // Restore the host's own visible rows; teammate writes stay in their own lists.
    const visibleRows = this.projectVisibleSessionRows(
      restored.filter((session) => host?.isSessionTabVisible(session.sessionId) === true)
    )
    this.personChatTabs.restore()
    const wasUnverifiable = this.structuredAgentSessionInventoryUnverifiable
    this.structuredAgentSessionInventoryUnverifiable =
      !host && this.hasPersistedStructuredAgentSessionStore()
    if (wasUnverifiable && !this.structuredAgentSessionInventoryUnverifiable) {
      this.notifyMobileSessionTabSnapshots()
    } else {
      emitStructuredSessionRecovery(visibleRows, (ids, delivery, desktopChatOnly) =>
        this.emitChangedMobileSessionTabWorktrees(ids, delivery, desktopChatOnly)
      )
    }
  }

  private projectVisibleSessionRows(rows: Iterable<VisibleStructuredSessionRow>, repair = false) {
    return projectVisibleStructuredSessionTabsBatch(this, rows, {
      readSavedOrder: ORCA_LAYOUT_OWNER_IS_MAIN || !this.hasAuthoritativeWindow(),
      getLocalSession: () => this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID),
      fallbackSavedOrder: (id) => this.savedStructuredSessionTabOrder(id),
      reopenClosedTabs: (ids) => this.clientSessionTabSelections.reopenManyForAllClients(ids),
      shouldRepair: repair
        ? (id, tabIds) => {
            const keys =
              this.acceptedRendererMobileSnapshotByWorktree.get(id)?.rendererTabIdentityKeys
            return (
              windowOwns(id) &&
              this.hasAuthoritativeWindow() &&
              this.selectMobileSessionTabsListeners(id).some(
                (s) => s.scope === 'agent-sessions' && s.clientKind !== 'mobile'
              ) &&
              tabIds.some((t) => !keys?.has(t))
            )
          }
        : undefined
    })
  }

  projectVisibleStructuredAgentSessionTabs(sessionIds: Iterable<string>): void {
    const result = this.projectVisibleSessionRows(
      collectVisibleLocalStructuredSessions(sessionIds),
      true
    )
    emitStructuredSessionRecovery(result, (ids, delivery, desktopChatOnly) =>
      this.emitChangedMobileSessionTabWorktrees(ids, delivery, desktopChatOnly)
    )
  }

  /** The one chat tab write. `person` is whom it is for, always named by the writer: a teammate's
   *  in their own Home goes to their own list, any other to the host's (teammate-rules.ts, rule 4). */
  async publishStructuredAgentSessionTab(input: PersonChatTabPublication): Promise<void> {
    input.workspaceAuthority?.check()
    if (this.publishPersonChatTab(input)) {
      return
    }
    const restore = () =>
      input.workspaceAuthority
        ? this.prepareStructuredAgentSessionStartupRestoration()
        : this.restoreStructuredAgentSessionTabs()
    const { tabId, referenceTabId, current, eligible } = await admitStructuredSessionTabPublication(
      input,
      restore
    )
    if (!eligible()) {
      throw new Error('Chat tab publication was superseded')
    }
    let savedOrder: MainSessionTabRows | undefined
    if (
      (ORCA_LAYOUT_OWNER_IS_MAIN ||
        !windowOwns(input.workspaceId) ||
        !this.hasAuthoritativeWindow()) &&
      !(ORCA_LAYOUT_OWNER_IS_MAIN && input.placedByWindow)
    ) {
      const saving = this.saveWindowlessAgentSessionTab(input.workspaceId, {
        ...input,
        eligible,
        ...(tabId ? { tabId } : {})
      })
      input.workspaceAuthority?.saving(saving.then(() => undefined))
      const attempted = input.placement ? await saving : false
      if (attempted) {
        savedOrder = this.savedStructuredSessionTabOrder(input.workspaceId)
        if (
          !savedOrder?.tabs.some(
            (tab) =>
              tab.type === 'agent-session' &&
              tab.sessionId === input.sessionId &&
              (tab.id === tabId || (!isReopenedChatTabId(tab.id) && !isReopenedChatTabId(tabId)))
          )
        ) {
          throw new Error('Chat tab publication was superseded')
        }
      }
    }
    const publication = { ...input, tabId, referenceTabId, eligible, savedOrder }
    this.projectStructuredAgentSessionTab(publication)
    input.workspaceAuthority?.committed()
    if (!eligible()) {
      throw new Error('Chat tab publication was superseded')
    }
    input.capture?.({
      tableId: current ?? null,
      presentation: {
        raw: this.currentLocalStructuredSessionPresentation(input.sessionId),
        saved:
          ORCA_LAYOUT_OWNER_IS_MAIN && input.placedByWindow
            ? []
            : [{ worktreeId: input.workspaceId, tabId }]
      }
    })
  }

  /** The caller owns the store write; this publishes only its current raw surface. */
  projectStructuredAgentSessionTab(input: StructuredSessionRawPublicationInput): void {
    const savedOrder =
      'savedOrder' in input
        ? input.savedOrder
        : (ORCA_LAYOUT_OWNER_IS_MAIN ||
              !windowOwns(input.workspaceId) ||
              !this.hasAuthoritativeWindow()) &&
            !(ORCA_LAYOUT_OWNER_IS_MAIN && input.placedByWindow)
          ? this.savedStructuredSessionTabOrder(input.workspaceId)
          : undefined
    projectStructuredSessionTab(this, { ...input, savedOrder }, (snapshot) =>
      this.emitMobileSessionTabsSnapshot(snapshot)
    )
  }

  async inspectTerminalProcess(
    terminalSelector: string,
    options?: { expectedIncarnationId?: string; scanChildProcesses?: boolean }
  ): Promise<PtyProcessInspection> {
    const leaf = this.resolveLiveLeafForHandle(terminalSelector)
    if (!leaf?.ptyId || !this.ptyController) {
      throw new Error('terminal_gone')
    }
    return inspectStructuredSessionTerminalProcess(
      leaf.ptyId,
      terminalSelector,
      this.ptyController,
      options
    )
  }

  async searchRepoRefs(
    repoSelector: string,
    query: string,
    limit = DEFAULT_REPO_SEARCH_REFS_LIMIT,
    selectorForm: RepoSearchRefSelectorForm = 'canonical',
    namespace?: 'remote',
    signal?: AbortSignal
  ): Promise<RuntimeRepoSearchRefs> {
    return this.repositoryRefQueries.search(
      repoSelector,
      query,
      limit,
      selectorForm,
      namespace,
      signal
    )
  }

  protected async resolveHostedReviewTarget(args: {
    repoSelector: string
    worktreeSelector?: string
  }): Promise<{ repo: Repo; repoPath: string }> {
    const repo = await this.resolveRepoSelector(args.repoSelector)
    if (!args.worktreeSelector) {
      return { repo, repoPath: repo.path }
    }

    const worktree = await this.resolveGitWorktreeSelector(args.worktreeSelector)
    if (worktree.repoId !== repo.id) {
      throw new Error('Access denied: worktree does not belong to repository')
    }
    return { repo, repoPath: worktree.path }
  }

  protected getHostedReviewExecutionOptions(repo: Repo, admissionTier?: GitAdmissionTier) {
    const localGitOptions = {
      ...this.getLocalGitExecutionOptionArgs(repo)[0],
      ...(admissionTier && { admissionTier })
    }
    return Object.keys(localGitOptions).length > 0
      ? { localGitExecOptions: localGitOptions }
      : undefined
  }

  protected getLocalGitExecutionOptionArgs(repo: Repo): [] | [LocalProjectGhExecOptions] {
    const localGitOptions = getLocalProjectGhExecOptions(this.requireStore(), repo)
    return Object.keys(localGitOptions).length > 0 ? [localGitOptions] : []
  }

  protected getAgentLaunchPlatformForWorkspace(
    scope: Pick<TerminalWorkspaceLaunchScope, 'repo' | 'path'> & { connectionId?: string | null }
  ): NodeJS.Platform {
    // Orchestration passes a repo-only scope; the platform never reads its id or folder.
    return agentLaunchPlatformForScope(this.requireStore(), {
      id: '',
      folderWorkspace: null,
      ...scope,
      connectionId: scope.connectionId ?? null
    })
  }

  protected resolveAgentLaunchRuntime = (
    scope: TerminalWorkspaceLaunchScope,
    agent: TuiAgent | undefined
  ): AgentLaunchRuntime => resolveAgentLaunchRuntime(this.requireStore(), scope, undefined, agent)

  /** A startup's fact: the workspace it starts in, else the new worktree a create is making. */
  protected resolveStartupAgentLaunchRuntime(
    repo: Repo,
    agent: TuiAgent,
    scope?: TerminalWorkspaceLaunchScope
  ) {
    const store = this.requireStore()
    return resolveStartupAgentLaunchRuntime(
      store,
      scope ?? newWorktreeLaunchScope(repo, store.getSettings()),
      agent
    )
  }
}
