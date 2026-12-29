import { getRepoRegistrationHostIds } from '#shared/repository/repo-host-identity'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { runtimeVisibleRepos } from '../workspaces/catalog/runtime-visible-catalog'
import { DetectedCheckoutsProducer } from './workspace-rows/detected-checkouts-producer'
import { WorkspaceLiveContentProducer } from './workspace-facts/workspace-live-content-producer'
import { DEFAULT_HIDE_SLEEPING_WORKSPACES } from '#shared/workspace-view/sleeping-workspace-visibility'
import {
  getConnectionExecutionHostId,
  isLocalExecutionHost,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { SidebarTemporalSnapshot } from '#shared/sidebar-list/feed/sidebar-temporal-snapshot'
import type { WorkspaceRowsProducer } from './workspace-rows/workspace-rows-producer'
import {
  SidebarRetentionOwner,
  type SidebarRetentionCandidates
} from './temporal/sidebar-retention-owner'
import type { AgentStatusStoreView } from './workspace-facts/workspace-activity-facts-producer'
import { SortStampsProducer } from './temporal/sort-stamps-producer'
import { isAgentRowSnoozed } from '../push/notifications/thread-notification-snoozes'
import { writeUnreadFlag } from '../workspaces/metadata/workspace-activity-records'
import { WorkspaceViewers } from './temporal/workspace-viewers'
import { clientRaisesUnreadFlagItself } from '#shared/worktree/metadata/workspace-unread-raise-capability'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import { TerminalUseProducer } from './temporal/terminal-use-producer'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId, worktreeIdentityKey } from '#shared/worktree/id'
import {
  getWorktreeIdFromHostIdentity,
  parseWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { resolveAgentWorkspaceExecutionHostId } from '../../agent-hooks/observations/restored-status-dead-terminal-sweep'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import {
  isWslMoveProjectBlocked,
  wslMoveProjectRefForWorkspace
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { ownsHostReadMarks } from '../../bots/team-share/teammate-rules'
import type { RpcCallerScope } from '../rpc/callers/rpc-caller-scope'
import type { AgentTransitionDetector } from '../../agent-hooks/observations/agent-transition-detector'
import type { WorkspaceActivityFactsSnapshot } from '#shared/sidebar-list/feed-facts/workspace-activity-facts'
import {
  buildWorkspaceReviewFacts,
  type WorkspaceReviewFactsSnapshot
} from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Repo } from '#shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import type { RuntimeClientEventBus } from '../client/events/runtime-client-event-bus'
import type { RuntimeSubscriptionRegistry } from '../client/runtime-subscription-registry'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { TerminalRunFactsRegister } from '../terminal/lifecycle/terminal-run-facts'
import type { WindowlessTerminalActivity } from '../terminal/stop/windowless-terminal-activity'
import type { ResolvedWorktreeSnapshot } from '../workspaces/catalog/runtime-resolved-worktree-cache'
import type { WorkspaceLifecycleQueue } from '../workspaces/lifecycle/workspace-lifecycle-queue'
import { SidebarClock } from './sidebar-clock'
import { WorkspaceActivity, type WorkspaceActivityDeps } from './workspace-facts/workspace-activity'

/** What the sidebar reads and hears from the runtime. */
export type SidebarFactsDeps = {
  store: RuntimeStore | null
  terminals: WorkspaceActivityDeps & {
    countLivePtys(worktreeId: string): number
    isSlept(worktreeId: string): boolean
  }
  worktrees: {
    listDetected(repo: Repo): Promise<DetectedWorktreeListResult>
    listResolved(): Promise<ResolvedWorktreeSnapshot>
    invalidateResolved(): void
  }
  /** Built after the sidebar. */
  workspaceRows(): WorkspaceRowsProducer | null
  workspaceLifecycle: WorkspaceLifecycleQueue | null
  resolveWorkspaceIdentity(worktreeId: string, hostId?: ExecutionHostId | null): WorkspaceIdentity
  resolveWorkspaceOwner(ws: WorkspaceIdentity, tabId: string | null): string
  agentTransitions: AgentTransitionDetector
  /** The dispatch a worker's pane is running. */
  dispatchOf(paneKey: string): string | undefined
  terminalActivity: WindowlessTerminalActivity
  terminalRunFacts: Pick<TerminalRunFactsRegister, 'onInput'>
  onClientEvent: RuntimeClientEventBus['on']
  onUnreadStateWritten(listener: () => void): () => void
  registerSubscriptionCleanup: RuntimeSubscriptionRegistry['register']
}

/**
 * What main tells the sidebar: workspace activity, main's sleeping retention, and the host's sort
 * stamps. Clients sort by those, so main keeps no order of its own.
 */
export class SidebarFacts {
  private readonly clock = new SidebarClock()
  /** The runtime reports terminal, tab and graph changes here. */
  readonly workspaceActivity: WorkspaceActivity
  readonly detectedCheckouts: DetectedCheckoutsProducer
  readonly workspaceLiveContent: WorkspaceLiveContentProducer
  private readonly sidebarTemporal: SidebarRetentionOwner
  readonly workspaceViewers: WorkspaceViewers
  readonly sortStamps: SortStampsProducer
  readonly terminalUse: TerminalUseProducer

  constructor(private readonly deps: SidebarFactsDeps) {
    const { store, terminals } = deps
    this.workspaceActivity = new WorkspaceActivity(terminals, this.clock)
    this.detectedCheckouts = new DetectedCheckoutsProducer({
      repos: () => runtimeVisibleRepos(store).filter((repo) => !isFolderRepo(repo)),
      listDetected: (repo) => deps.worktrees.listDetected(repo),
      onClientEvent: (listener, options) => deps.onClientEvent(listener, options)
    })
    this.workspaceLiveContent = new WorkspaceLiveContentProducer({
      leafGroups: () => terminals.leavesByPtyId().values(),
      countLivePtys: (worktreeId) => terminals.countLivePtys(worktreeId)
    })
    this.sidebarTemporal = new SidebarRetentionOwner(this.clock, {
      // The durable file keeps the hide form; the window reads it the same way at hydration.
      showSleepingWorkspaces: () =>
        !(store?.getUI?.().hideSleepingWorkspaces ?? DEFAULT_HIDE_SLEEPING_WORKSPACES),
      // The workspaces producer's own rows, so retention keys never need a listing of their own.
      rowKeys: () => {
        const rows = deps.workspaceRows()?.snapshot()?.rows
        // The domain keys its rows host-qualified; a bare key names no host and is no row here.
        return rows
          ? Object.keys(rows).flatMap((key) => parseWorktreeHostIdentity(key) ?? [])
          : null
      },
      watchRowKeys: (changed) => deps.workspaceRows()?.revision.onChange(changed) ?? (() => {}),
      retentionCandidates: () => this.readSidebarRetentionCandidates()
    })
    this.workspaceViewers = new WorkspaceViewers(
      Date.now,
      (worktreeId, hostId) => deps.resolveWorkspaceIdentity(worktreeId, hostId),
      (ws, tabId) => deps.resolveWorkspaceOwner(ws, tabId)
    )
    this.sortStamps = new SortStampsProducer({
      store: () => store,
      isWriteFenced: (worktreeId) => this.isWriteFenced(worktreeId),
      onClientEvent: (listener, options) => deps.onClientEvent(listener, options),
      isViewing: (worktreeId, paneKey, hostId) =>
        this.workspaceViewers.isViewing(worktreeId, paneKey, hostId),
      isSnoozed: (paneKey) => {
        const row = store && deps.agentTransitions.latestRow(paneKey)
        return !!row && isAgentRowSnoozed(store, row, deps.dispatchOf(paneKey))
      },
      onStampsWritten: (worktreeId) => {
        deps.worktrees.invalidateResolved()
        deps.terminalActivity.stampNotices.schedule(worktreeId)
      },
      isHostListPane: (paneKey, worktreeId) =>
        deps.agentTransitions.isHostListPane(paneKey, worktreeId),
      now: Date.now
    })
    this.terminalUse = new TerminalUseProducer({
      store: () => store,
      workspaceOfPty: (ptyId) => {
        // A paired server's terminal is that server's to record.
        const pty = isRemoteRuntimePtyId(ptyId) ? undefined : terminals.ptysById.get(ptyId)
        if (!pty?.worktreeId) {
          return null
        }
        const hostId = getConnectionExecutionHostId(pty.connectionId)
        return {
          worktreeId: pty.worktreeId,
          sshHostId: hostId === LOCAL_EXECUTION_HOST_ID ? null : hostId
        }
      },
      isWriteFenced: (worktreeId) => this.isWriteFenced(worktreeId)
    })
    this.subscribe()
  }

  private subscribe(): void {
    const { agentTransitions, store } = this.deps
    this.workspaceActivity.facts.onWorkspaceRefreshed((worktreeId) =>
      this.workspaceLiveContent.refresh(worktreeId)
    )
    this.workspaceActivity.facts.revision.onChange(() => this.sidebarTemporal.noteActivityChange())
    store?.onUIChanged?.(() => this.sidebarTemporal.noteViewChange())
    this.deps.terminalRunFacts.onInput((ptyId, now) => this.terminalUse.noteTerminalUse(ptyId, now))
    // Only the sidebar's stamps pay for byte scanning; hookless titles then reach all detector readers.
    this.deps.onClientEvent(
      (event) => {
        if (event.type === 'terminalSideEffects') {
          agentTransitions.noteTerminalSideEffects(event.batch)
        }
      },
      // Every list's: the detector feeds orchestration, and splits the owner's feeds itself.
      { consumesTerminalSideEffects: true, tabLists: 'every' }
    )
    // A Done may re-tier when the workspace's unread flag changes.
    this.deps.onUnreadStateWritten(() => this.sortStamps.noteRecordsWritten())
  }

  private isWriteFenced(worktreeId: string): boolean {
    return isWslMoveProjectBlocked(
      this.deps.store ?? undefined,
      wslMoveProjectRefForWorkspace(worktreeId)
    )
  }

  getWorkspaceActivityFacts(): WorkspaceActivityFactsSnapshot {
    return this.workspaceActivity.facts.snapshot()
  }

  /** Read host-persisted PR facts on demand; windows save cache updates within a second, while orcad uses its existing profile. */
  async getWorkspaceReviewFacts(): Promise<WorkspaceReviewFactsSnapshot> {
    const { store } = this.deps
    if (!store) {
      return { facts: {} }
    }
    const { worktrees } = await this.deps.worktrees.listResolved()
    return {
      facts: buildWorkspaceReviewFacts(worktrees, store.getRepos(), store.getGitHubCache().pr)
    }
  }

  getSidebarTemporalSnapshot(): SidebarTemporalSnapshot {
    return this.sidebarTemporal.snapshot()
  }

  onSidebarTemporalChange(listener: () => void): () => void {
    return this.sidebarTemporal.revision.onChange(listener)
  }

  beginSidebarListSession(sessionId: string): void {
    this.sidebarTemporal.beginSession(sessionId)
  }

  /** After a restart, once hook rows and the provider's PTYs settle: drop tiers nothing backs. */
  async reconcileSortStampTiers(provider: {
    probePtyLiveness?: (ptyId: string) => Promise<boolean | null>
  }): Promise<void> {
    const store = this.deps.store
    await this.sortStamps
      .reconcileStoredTiers({
        isLocalWorkspace: (worktreeId) =>
          !!store && isLocalExecutionHost(this.workspaceHostId(worktreeId)),
        terminalPtyIds: (worktreeId) => {
          const session = store?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
          const ptyIds = new Set<string>()
          for (const tab of session?.tabsByWorktree?.[worktreeId] ?? []) {
            if (tab.ptyId) {
              ptyIds.add(tab.ptyId)
            }
            for (const ptyId of Object.values(
              session?.terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId ?? {}
            )) {
              ptyIds.add(ptyId)
            }
          }
          for (const pty of this.deps.terminals.ptysById.values()) {
            if (pty.worktreeId === worktreeId) {
              ptyIds.add(pty.ptyId)
            }
          }
          return [...ptyIds]
        },
        // A provider that cannot probe proves nothing absent.
        probePtyLiveness: async (ptyId) => (await provider.probePtyLiveness?.(ptyId)) ?? null
      })
      .catch((error: unknown) => console.warn('[sidebar] sort tier reconcile failed:', error))
  }

  /** A paired desktop connected; while one that raises the unread flag itself is here, this host doesn't. */
  noteRuntimeClient(connectionId: string, capabilities: readonly RuntimeCapability[]): void {
    if (!clientRaisesUnreadFlagItself(capabilities)) {
      return
    }
    this.workspaceViewers.noteSelfRaisingClient(connectionId)
    this.deps.registerSubscriptionCleanup(
      `sidebar-self-raising-${connectionId}`,
      () => this.workspaceViewers.dropClient(connectionId),
      connectionId
    )
  }

  /** A phone holding the workspace's session open has it on screen: its flag is read and stays down.
   *  A teammate's phone neither reads nor holds the owner's flag (rule 6). */
  readAndHoldPhoneSession(worktreeId: string, reader: RpcCallerScope | undefined): () => void {
    if (!ownsHostReadMarks(reader)) {
      return () => {}
    }
    const hostId = this.workspaceHostId(worktreeId)
    const workspace = {
      worktreeId,
      sshHostId: hostId && parseExecutionHostId(hostId)?.kind === 'ssh' ? hostId : null
    }
    // Phone ids cannot disambiguate same-id workspaces on two hosts; guessing would clear another host's unread flag.
    if (
      !this.isTwinRepoWorkspace(worktreeId) &&
      writeUnreadFlag(this.deps.store, workspace, false)
    ) {
      this.deps.terminalActivity.stampNotices.cancel(worktreeId)
      this.deps.terminalActivity.notifyStamped(worktreeId)
    }
    return this.workspaceViewers.openPhoneSession(worktreeId)
  }

  private isTwinRepoWorkspace(worktreeId: string): boolean {
    if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
      return false
    }
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    return getRepoRegistrationHostIds(this.deps.store?.getRepos() ?? [], repoId).size > 1
  }

  private workspaceHostId(worktreeId: string): ExecutionHostId | null {
    const store = this.deps.store
    return store
      ? resolveAgentWorkspaceExecutionHostId(worktreeId, {
          getRepo: (repoId) => store.getRepo(repoId),
          getWorktreeMeta: (id) => store.getWorktreeMeta(id),
          getFolderWorkspace: (id) => store.getFolderWorkspace(id),
          getProjectGroups: () => store.getProjectGroups()
        })
      : null
  }

  /** Attach before the agent transitions do, so the statuses present at attach arrive as seeds. */
  attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    const detachActivity = this.workspaceActivity.facts.attachAgentStatusStore(store)
    return () => {
      detachActivity()
      this.sidebarTemporal.dispose()
      this.deps.terminalActivity.stampNotices.dispose()
    }
  }

  private readSidebarRetentionCandidates(): SidebarRetentionCandidates {
    const { facts } = this.workspaceActivity.facts.snapshot()
    const paused = new Set(
      (this.deps.workspaceLifecycle?.pausedKeys() ?? []).map(getWorktreeIdFromHostIdentity)
    )
    return {
      // A command whose host never confirmed it keeps the row shown, tabs or not.
      isActive: (worktreeId) => worktreeId in facts || paused.has(worktreeIdentityKey(worktreeId)),
      // A sleep this host ran (or is running) is definitive: no grace.
      isUnverifiableGap: (worktreeId) =>
        !this.deps.terminals.isSlept(worktreeId) &&
        (this.deps.terminals.mobileSessionTabsByWorktree
          .get(worktreeId)
          ?.tabs.some((tab) => tab.type === 'terminal') ??
          [...this.deps.terminals.tabs().values()].some((tab) => tab.worktreeId === worktreeId))
    }
  }
}
