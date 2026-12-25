import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { hasPersistedStructuredAgentSessionStore } from '../../agent-session/records/agent-session-record-store-slot'
import type { StructuredSessionRawPublicationInput } from './structured-session-tab-publication'
import { OrcaRuntimeWithGetWorktreePs } from '../../workspaces/process-listing/workspace-process-listing'
import { ChatTabPublisher, type ChatTabPublisherHost } from './chat-tab-publisher'
import { RestoredChatTabs } from './restored-chat-tabs'
import { StructuredSessionCreates } from './structured-session-creates'
import { StructuredSessionResumeCheck } from './structured-session-resume-check'
import { StructuredSessionStartup } from './structured-session-startup'
import { VisibleChatTabs, type VisibleChatTabsHost } from './visible-chat-tabs'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { PersonChatTabPublication } from '../person/person-session-tab-writes'
import type { RuntimeRepoSearchRefs } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { RepoSearchRefSelectorForm } from '../../../git/refs/resolution/legacy-ref-selectors'
import { REPO_SEARCH_REFS_DEFAULT_LIMIT as DEFAULT_REPO_SEARCH_REFS_LIMIT } from '#shared/git/refs/repo-search-limits'
import type { Repo } from '#shared/repository/repo-types'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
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
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchRuntime } from '#shared/agent-launch/startup/agent-launch-runtime'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import type { TerminalProcessInspection as PtyProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'

export type AgentLaunchScope = Parameters<
  RuntimeStructuredSessionTabs['getAgentLaunchPlatformForWorkspace']
>[0]

/** Creates, restores and shows this host's chats, and resolves what an agent launch runs on. */
export abstract class RuntimeStructuredSessionTabs extends OrcaRuntimeWithGetWorktreePs {
  abstract resolveLocalStructuredSessionSnapshotWorktreeId(worktreeId: string): string
  abstract resolveLocalStructuredSessionSnapshotDestination(worktreeId: string): string | null

  readonly structuredResumeCheck = new StructuredSessionResumeCheck({
    requireStore: () => this.requireStore(),
    prepareHostAgentLaunch: (agent) => this.accounts.prepareHostAgentLaunch(agent),
    resolveWorkspacePath: async (selector) =>
      (await this.resolveRuntimeFileTarget(selector)).worktree.path,
    getLaunchEnv: (...args) => this.structuredAgentLaunchEnv(...args),
    resolveLocation: (...args) => this.structuredSessionLocations.resolve(...args),
    getAccountHomeResolver: (...args) => this.structuredAccountHomes.resolverFor(...args)
  })

  readonly structuredSessionCreates = new StructuredSessionCreates({
    workspaces: {
      locations: this.structuredSessionLocations,
      requireStore: () => this.requireStore(),
      resolveFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
      resolveRepo: (selector) => this.resolveRepoSelector(selector)
    },
    accounts: {
      homes: this.structuredAccountHomes,
      prepareLaunch: (agent) => this.accounts.prepareHostAgentLaunch(agent),
      launchEnv: (...args) => this.structuredAgentLaunchEnv(...args)
    },
    cliWriterGuard: this.cliWriterGuard,
    cliSources: {
      rows: () => this.getAgentProviderSessionRows(),
      routeOf: (source) => this.getStructuredAgentCliSourceRoute(source)
    },
    getCodexResumePreparer: () => this.prepareAiVaultSessionResumeFn
  })

  protected readonly structuredSessionStartup = new StructuredSessionStartup({
    hasSavedRecords: () => hasPersistedStructuredAgentSessionStore(getProfileUserDataPath()),
    ensureSessionHost: (request) => this.ensureStructuredAgentSessionHost(request),
    refreshPtyRecords: () => this.refreshMobileSessionPtyRecords(),
    continueAfterRestoration: (restoration) => this.continueAfterStartupRestoration(restoration),
    restoreTabs: () => this.restoredChatTabs.restore()
  })

  private readonly chatTabSurfaces: VisibleChatTabsHost['surfaces'] &
    ChatTabPublisherHost['surfaces'] = {
    mobileSessionTabsByWorktree: this.mobileSessionTabsByWorktree,
    storeMobileSessionSnapshot: (...stored) => this.storeMobileSessionSnapshot(...stored),
    reopenClosedMobileSessionTab: (...tab) => this.reopenClosedMobileSessionTab(...tab),
    resolveLocalStructuredSessionSnapshotWorktreeId: (id) =>
      this.resolveLocalStructuredSessionSnapshotWorktreeId(id),
    resolveLocalStructuredSessionSnapshotDestination: (id) =>
      this.resolveLocalStructuredSessionSnapshotDestination(id),
    hydrateHeadlessMobileSessionTabsFromWorkspaceSession: (...list) =>
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(...list)
  }

  private readonly visibleChatTabs = new VisibleChatTabs({
    surfaces: this.chatTabSurfaces,
    listeners: this.mobileSessionTabListeners,
    getPublication: () => this.sessionTabsPublication,
    getLocalSession: () => this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID),
    savedOrderOf: (id) => this.savedStructuredSessionTabOrder(id),
    reopenForAllClients: (ids) => this.clientSessionTabSelections.reopenManyForAllClients(ids),
    hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
    windowMissesTab: (id, tabIds) => {
      const keys = this.acceptedRendererMobileSnapshotByWorktree.get(id)?.rendererTabIdentityKeys
      return tabIds.some((tabId) => !keys?.has(tabId))
    }
  })

  private readonly restoredChatTabs = new RestoredChatTabs({
    startup: this.structuredSessionStartup,
    workspaceChatRecords: this.workspaceChatRecords,
    visibleTabs: this.visibleChatTabs,
    localChatTabs: this.localChatTabs,
    getPublication: () => this.sessionTabsPublication,
    getStore: () => this.store,
    hydrateSavedTabs: () => {
      for (const worktreeId of this.getKnownWorkspaceSessionWorktreeIds()) {
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
          allowAttachedWindow: true,
          onlyRuntimeOwnedTerminals: true
        })
      }
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession()
    },
    changeSavedTabs: (...changes) => this.changeWindowlessChatTabsBatch(...changes),
    restorePersonTabs: () => this.personChatTabs.restore()
  })

  private readonly chatTabPublisher = new ChatTabPublisher({
    surfaces: this.chatTabSurfaces,
    publishToPerson: (input) => this.publishPersonChatTab(input),
    prepareStartup: () => this.prepareStructuredAgentSessionStartupRestoration(),
    restoreTabs: () => this.restoreStructuredAgentSessionTabs(),
    saveTab: (...tab) => this.saveWindowlessAgentSessionTab(...tab),
    savedOrderOf: (id) => this.savedStructuredSessionTabOrder(id),
    presentationOf: (sessionId) => this.currentLocalStructuredSessionPresentation(sessionId),
    emit: (snapshot) => this.emitMobileSessionTabsSnapshot(snapshot)
  })

  getStructuredAgentSessionCreateSupport(
    ...args: Parameters<StructuredSessionCreates['support']>
  ): ReturnType<StructuredSessionCreates['support']> {
    return this.structuredSessionCreates.support(...args)
  }

  structuredAgentSessionLaunchSeedOptions(
    ...args: Parameters<StructuredSessionCreates['launchSeedOptions']>
  ): Record<string, string> | undefined {
    return this.structuredSessionCreates.launchSeedOptions(...args)
  }

  resolveStructuredAgentSessionCreateIntent(
    ...args: Parameters<StructuredSessionCreates['resolveIntent']>
  ): ReturnType<StructuredSessionCreates['resolveIntent']> {
    return this.structuredSessionCreates.resolveIntent(...args)
  }

  restoreStructuredAgentSessionTabs(): Promise<void> {
    return this.structuredSessionStartup.restoreTabs()
  }

  prepareStructuredAgentSessionStartupRestoration(): Promise<void> {
    return this.structuredSessionStartup.prepare()
  }

  projectVisibleStructuredAgentSessionTabs(sessionIds: Iterable<string>): void {
    this.visibleChatTabs.publish(sessionIds)
  }

  publishStructuredAgentSessionTab(input: PersonChatTabPublication): Promise<void> {
    return this.chatTabPublisher.publish(input)
  }

  projectStructuredAgentSessionTab(input: StructuredSessionRawPublicationInput): void {
    this.chatTabPublisher.project(input)
  }

  async inspectTerminalProcess(
    terminalSelector: string,
    options?: {
      expectedIncarnationId?: string
      scanChildProcesses?: boolean
      includeForegroundCommandLines?: boolean
    }
  ): Promise<PtyProcessInspection> {
    const leaf = this.resolveLiveLeafForHandle(terminalSelector)
    if (!leaf?.ptyId || !this.ptyController) {
      throw new Error('terminal_gone')
    }
    if (this.ptyController.inspectProcess) {
      // Preserve one-argument unfenced calls; providers may use arity to select legacy versus fenced inspection.
      const inspection =
        options === undefined
          ? await this.ptyController.inspectProcess(leaf.ptyId)
          : await this.ptyController.inspectProcess(leaf.ptyId, options)
      const evidence = inspection.foregroundProcessEvidence
      // The runtime handle is the request identity on this wire; keep the
      // host-owned leaf PTY id out of the client-facing comparison.
      const relayPtyId = parseAppSshPtyId(leaf.ptyId)?.relayPtyId
      const evidenceBelongsToLeaf =
        evidence !== undefined && (evidence.ptyId === leaf.ptyId || evidence.ptyId === relayPtyId)
      return evidenceBelongsToLeaf
        ? { ...inspection, foregroundProcessEvidence: { ...evidence, ptyId: terminalSelector } }
        : inspection
    }
    const foregroundProcess = await this.ptyController.getForegroundProcess(leaf.ptyId)
    const hasChildProcesses = (await this.ptyController.hasChildProcesses?.(leaf.ptyId)) ?? false
    return { foregroundProcess, hasChildProcesses }
  }

  async searchRepoRefs(
    repoSelector: string,
    query: string,
    limit = DEFAULT_REPO_SEARCH_REFS_LIMIT,
    selectorForm: RepoSearchRefSelectorForm = 'canonical',
    namespace?: 'remote',
    signal?: AbortSignal
  ): Promise<RuntimeRepoSearchRefs> {
    return this.repositories.refQueries.search(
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
