import type { ClientHostedPageReconciliationWindow } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import type {
  RemovedMobileSessionWorktree,
  ScopedTitleAuthorityObserver
} from '../../construction/runtime-session-state-types'
import {
  hostMobileTerminalTheme,
  notifyHostMobileTerminalThemeSnapshots
} from '../../session-lifecycle/projection/host-mobile-terminal-theme'
import { SurfaceWorkspaceFinder } from '../../window-ownership/surface-workspace-finder'
import { createSessionTabsInventory } from '../inventory/session-tabs-inventory-wiring'
import { createLayoutTabEdits } from '../layout/layout-tab-edit-wiring'
import { MainOwnedTabLists } from '../layout/main-owned-tab-lists'
import { createTabListClients } from '../person/tab-list-client-wiring'
import {
  createListedTerminals,
  createSessionPtyRecordsRefresh,
  createTabRestoration
} from '../restoration/listed-terminal-wiring'
import { NonMainSnapshotKeyCache } from '../restoration/non-main-snapshot-keys'
import type { InstallableTabLists } from '../restoration/window-tab-list-install'
import { AllTabFrames } from './all-tab-frames'
import type { HeldTabLists } from './held-tab-lists'
import { RemovedTabLists } from './removed-tab-lists'
import type { SessionTabLists, SessionTabListsDeps } from './session-tab-lists-contract'
import { SessionTabProjection } from './session-tab-projection'
import { TabListAnnouncements } from './tab-list-announcements'
import { createTabListLabels } from './tab-list-label-wiring'
import { createTabListPublication } from './tab-list-publication-wiring'
import { TabListTouches } from './tab-list-touches'
import { WorkspaceTabFrames, WorkspaceTabListing } from './workspace-tab-frames'

/** What the part itself holds, for the collaborators that write or read it. */
type SessionTabListState = {
  readonly lists: HeldTabLists
  readonly hostedPages: ClientHostedPageReconciliationWindow
  readonly removedFences: Map<string, RemovedMobileSessionWorktree>
  titleAuthority(): ScopedTitleAuthorityObserver | null
}

/** The collaborators behind `SessionTabListsPart`. They write lists and announce them through `tabs`,
 *  whose own collaborators are these and so not there yet: read those in closures alone. */
export function createTabListCollaborators(
  deps: SessionTabListsDeps,
  tabs: SessionTabLists,
  { lists, hostedPages, removedFences, titleAuthority }: SessionTabListState
) {
  const clients = createTabListClients(deps, tabs, hostedPages, projectForClient)
  const { mobileSessionTabListeners: listeners, clientTabLists } = clients
  const published = createTabListPublication(deps, tabs, {
    lists,
    listeners,
    hostedPages,
    projectForClient,
    touch
  })
  const {
    sessionTabsInventoryPublication: inventory,
    sessionTabsPublication: publication,
    agentSenderFrames: senderFrames
  } = published
  const labels = createTabListLabels(deps, tabs, touch)
  const terminals = createListedTerminals(deps, tabs)
  const { hydration, retiredTerminals, preservation } = createTabRestoration(deps, tabs)

  const mainOwned = new MainOwnedTabLists(deps, {
    lists,
    preservation,
    titleAuthority,
    scheduleChanged: (worktreeId) => publication.schedule(worktreeId)
  })

  // Phones keep the palette of the last frame, so rows drawn in the host's own go out again when it changes.
  const theme = hostMobileTerminalTheme(deps.host.store, () =>
    notifyHostMobileTerminalThemeSnapshots(
      listeners.size > 0,
      lists.byWorkspace.values(),
      () => publication.createDelivery(),
      (snapshot) => tabs.toMobileSessionTabsResult(snapshot),
      () => publication.nextSequence()
    )
  )
  const projection = new SessionTabProjection(deps, {
    lists,
    theme,
    tabs,
    titles: labels.sessionTitles,
    captureMainOwnership: () => tabs.captureMainOwnership()
  })

  const announcements = new TabListAnnouncements(deps, {
    lists,
    listeners,
    publication,
    toResult: (snapshot) => tabs.toMobileSessionTabsResult(snapshot),
    hydrate: (...rows) => hydration.hydrate(...rows)
  })
  const touches: TabListTouches = new TabListTouches(deps, {
    lists,
    listeners,
    publication,
    announcements
  })
  const removals = new RemovedTabLists(deps, {
    listeners,
    publication,
    conversationTitles: labels.savedConversationTitles,
    selections: tabs.clientSessionTabSelections,
    hostedPages,
    closedTabs: tabs.closedTabs
  })

  const frames: WorkspaceTabFrames = new WorkspaceTabFrames(deps, {
    lists,
    projection,
    publication,
    inventory,
    senderFrames,
    selections: tabs.clientSessionTabSelections,
    hostedPages,
    clientTabLists,
    readRuns: tabs.readRuns,
    viewedHome: tabs.viewedHome
  })
  const ptyRecords = createSessionPtyRecordsRefresh(deps)
  const listing = new WorkspaceTabListing(deps, {
    frames,
    refreshPtyRecords: (worktreeId) => tabs.refreshMobileSessionPtyRecords(worktreeId),
    pairedTerminals: terminals.pairedRendererTerminals,
    hydrate: (...rows) => hydration.hydrate(...rows)
  })
  const allFrames = new AllTabFrames(deps, {
    lists,
    acceptedWindowSnapshots: tabs.acceptedWindowSnapshots,
    projection,
    publication,
    senderFrames,
    clientTabLists
  })

  const installable: InstallableTabLists = {
    lists,
    acceptedWindowSnapshots: tabs.acceptedWindowSnapshots,
    removedFences,
    nonMainKeys: new NonMainSnapshotKeyCache(),
    pairedTerminals: terminals.pairedRendererTerminals,
    retiredTerminals,
    preservation,
    selections: tabs.clientSessionTabSelections,
    statusHeartbeat: touches.statusHeartbeat,
    publication,
    hydrate: (...rows) => hydration.hydrate(...rows),
    announceRemoved: (worktreeId) => tabs.notifyMobileSessionTabsRemoved(worktreeId)
  }

  // Clients and the publication are wired before the frames and touches they use.
  function projectForClient(...frame: Parameters<WorkspaceTabFrames['projectForClient']>) {
    return frames.projectForClient(...frame)
  }
  function touch(...touched: Parameters<TabListTouches['touch']>): void {
    touches.touch(...touched)
  }

  return {
    /** Offered to other parts by their contract names. */
    offered: {
      ...clients,
      agentStatusHeartbeat: touches.statusHeartbeat,
      ...published,
      ...labels,
      ...terminals,
      ...createLayoutTabEdits(deps, tabs),
      sessionTabsInventory: createSessionTabsInventory(deps, tabs, inventory, allFrames, ptyRecords)
    },
    conversationTitles: labels.savedConversationTitles,
    statusTabLists: clients.statusTabLists,
    finder: new SurfaceWorkspaceFinder(deps, lists.byWorkspace),
    hydration,
    mainOwned,
    theme,
    projection,
    announcements,
    touches,
    removals,
    frames,
    ptyRecords,
    listing,
    installable
  }
}

export type TabListCollaborators = ReturnType<typeof createTabListCollaborators>
