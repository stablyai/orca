import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '#shared/sidebar-list/feed/sidebar-inputs-switch'
import { getMainHttpClient } from '../../network/http-client'
import { CollapseWriteOrder } from '../client/settings/workspace-view-collapse-writes'
import { requireSwitchedOn } from '../construction/require-sidebar-inputs-enabled'
import { getRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'
import { SidebarInputsFeed } from './feed/sidebar-inputs-feed'
import { RepoIconDataUrls } from './repo-icons/repo-icon-data-urls'
import { SidebarFacts } from './sidebar-facts'
import type { SidebarInputs, SidebarInputsDeps } from './sidebar-inputs-contract'
import { sidebarInputsFeedDomains } from './sidebar-inputs-feed-domains'
import { PairedServerRowsProducer } from './workspace-rows/paired-server-rows-producer'
import { WorkspaceRowsProducer } from './workspace-rows/workspace-rows-producer'

export class SidebarInputsPart implements SidebarInputs {
  readonly sidebarFacts: SidebarFacts | null
  readonly workspaceRows: WorkspaceRowsProducer | null

  readonly ownershipRows = new PairedServerRowsProducer({
    // Ownership needs a paired project's rows even with window-owned sidebars, where nothing polls.
    fallbackDemand: ORCA_SIDEBAR_INPUTS_IS_MAIN
      ? () => showsPairedServerRows(this.sidebarInputsFeed, this.deps)
      : null,
    hostLabelOverrides: () => getHostDisplayLabelOverrides(this.deps.host.store?.getSettings?.())
  })

  readonly pairedServerRows = ORCA_SIDEBAR_INPUTS_IS_MAIN ? this.ownershipRows : null

  // The phone's page shell loads no https image, so it draws repo icons from these.
  readonly repoIconDataUrls = new RepoIconDataUrls({
    repos: () => this.deps.host.store?.getRepos() ?? [],
    projectGroups: () => this.deps.host.store?.getProjectGroups?.() ?? [],
    fetch: (url, init) => getMainHttpClient().fetch(url, init),
    encoder: () => getRuntimeDesktopSurface().encodeRepoIconPng
  })

  readonly collapseWriteOrder = ORCA_SIDEBAR_INPUTS_IS_MAIN ? new CollapseWriteOrder() : null

  readonly sidebarInputsFeed = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? new SidebarInputsFeed(
        () => feedDomains(this, this.deps),
        (event) => this.deps.events.emitClientEvent(event)
      )
    : null

  constructor(private readonly deps: SidebarInputsDeps) {
    // Both subscribe while they are built, facts first.
    this.sidebarFacts = ORCA_SIDEBAR_INPUTS_IS_MAIN
      ? createSidebarFacts(deps, () => this.workspaceRows)
      : null
    this.workspaceRows = ORCA_SIDEBAR_INPUTS_IS_MAIN ? createWorkspaceRows(deps) : null
  }
}

// Outside the class, so a build with the switch off drops them.

function showsPairedServerRows(
  feed: SidebarInputsFeed | null,
  { window, host }: SidebarInputsDeps
): boolean {
  const { authoritativeWindowId } = window
  return (
    feed?.subscribed === true ||
    (authoritativeWindowId !== null &&
      authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      host.store?.getUI?.().sidebarOpen !== false)
  )
}

function feedDomains(
  { sidebarFacts, pairedServerRows, workspaceRows, repoIconDataUrls }: SidebarInputsPart,
  { host, events, workspaces }: SidebarInputsDeps
): ReturnType<typeof sidebarInputsFeedDomains> {
  return sidebarInputsFeedDomains({
    facts: requireSwitchedOn(sidebarFacts),
    pairedServerRows: requireSwitchedOn(pairedServerRows),
    workspaceLifecycle: requireSwitchedOn(workspaces.workspaceLifecycle),
    workspaceRows: requireSwitchedOn(workspaceRows),
    repoIcons: repoIconDataUrls,
    store: () => host.store,
    onClientEvent: (listener, options) => events.clientEvents.on(listener, options),
    onInstallationIdLoaded: (id) => host.setOwnStoreInstallationId(id)
  })
}

function createSidebarFacts(
  {
    window,
    host,
    records,
    catalog,
    events,
    ptyHost,
    agents,
    tabs,
    stops,
    workspaces
  }: SidebarInputsDeps,
  workspaceRows: () => WorkspaceRowsProducer | null
): SidebarFacts {
  return new SidebarFacts({
    store: host.store,
    terminals: {
      tabs: () => records.windowTabs,
      leaves: () => records.leaves,
      leavesByPtyId: () => records.leavesByPtyId,
      getLeavesForPty: (ptyId) => records.getLeavesForPty(ptyId),
      ptysById: records.ptysById,
      getPtyLivenessVerdict: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId),
      isPtyStopRequested: (ptyId) => ptyHost.isPtyStopRequested(ptyId),
      mobileSessionTabsByWorktree: tabs.mobileSessionTabsByWorktree,
      sessionTabsPublication: tabs.sessionTabsPublication,
      countLivePtys: (worktreeId) => stops.getLivePtyIdsForWorktree(worktreeId, 'host').size,
      isSlept: (worktreeId) => ptyHost.terminalLeases.sleepStates.hasWorktree(worktreeId)
    },
    worktrees: {
      listDetected: (repo) => catalog.listDetectedWorktreesForResolvedRepo(repo),
      listResolved: () => catalog.listResolvedWorktreeSnapshot(),
      invalidateResolved: () => catalog.invalidateResolvedWorktreeCache()
    },
    workspaceRows,
    workspaceLifecycle: workspaces.workspaceLifecycle,
    resolveWorkspaceIdentity: (...workspace) => catalog.resolveWorkspaceIdentity(...workspace),
    resolveWorkspaceOwner: (...tab) => window.windowOwnership.groups.ownerOfTab(...tab),
    agentTransitions: agents.agentTransitions,
    dispatchOf: (paneKey) =>
      agents.getAgentStatusOrchestrationContextForPaneKey(paneKey)?.dispatchId,
    terminalActivity: agents.terminalActivity,
    terminalRunFacts: records.terminalRunFacts,
    onClientEvent: (...args) => events.clientEvents.on(...args),
    onUnreadStateWritten: (listener) => workspaces.onUnreadStateWritten(listener),
    registerSubscriptionCleanup: (...args) => events.subscriptions.register(...args)
  })
}

function createWorkspaceRows({
  host,
  catalog,
  events,
  workspaces
}: SidebarInputsDeps): WorkspaceRowsProducer {
  return new WorkspaceRowsProducer({
    store: host.store,
    // Join metadata at read time so writes do not wait on Git scans.
    scan: () => catalog.worktreeCatalog.scanRepos(),
    join: (scans) => catalog.worktreeCatalog.joinScans(scans),
    visible: (snapshot) => catalog.visibleResolvedWorktreeSnapshot(snapshot),
    lifecycle: workspaces.workspaceLifecycle,
    onClientEvent: (listener, options) => events.clientEvents.on(listener, options)
  })
}
