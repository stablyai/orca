import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '#shared/workspace-session/teammate-homes-session-partition'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import { PersonChatTabs } from '../person/person-chat-tabs'
import { ChatTabPublisher, type ChatTabPublisherHost } from './chat-tab-publisher'
import type { ChatTabsDeps } from './chat-tabs-contract'
import { LocalChatTabs } from './local-chat-tabs'
import { publishPersonChatTab } from './person-chat-tab-publication'
import { RestoredChatTabs } from './restored-chat-tabs'
import { StructuredSessionStartup } from './structured-session-startup'
import { VisibleChatTabs, type VisibleChatTabsHost } from './visible-chat-tabs'
import { WindowlessChatTabs } from './windowless-chat-tabs'
import { WorkspaceChatRecords } from './workspace-chat-records'
import { workspaceTakesTabs } from '../../workspace-layout/tab-workspace-moves'

/** Where the host's own list shows a workspace's chats, which may be under another name for its folder. */
export type ChatTabDestinations = {
  resolveLocalStructuredSessionSnapshotWorktreeId(worktreeId: string): string
  resolveLocalStructuredSessionSnapshotDestination(worktreeId: string): string | null
}

type ChatTabControls = {
  localChatTabs: LocalChatTabs
  personChatTabs: PersonChatTabs
  structuredSessionStartup: StructuredSessionStartup
  workspaceChatRecords: WorkspaceChatRecords
  visibleChatTabs: VisibleChatTabs
  chatTabPublisher: ChatTabPublisher
}

/** Wires how chat tabs are listed, saved, published and restored at startup. */
export function createChatTabControls(
  deps: ChatTabsDeps,
  destinations: ChatTabDestinations
): ChatTabControls {
  const { mainSurfaces, host, sessions, tabs, chatHost, recovery } = deps
  const windowlessTabs = new WindowlessChatTabs(deps)
  const localChatTabs = new LocalChatTabs({
    snapshots: tabs.mobileSessionTabsByWorktree,
    tryGetHostId: (worktreeId) => sessions.workspaceSessions.tryGetHostId(worktreeId),
    publish: (worktreeId, snapshot) =>
      tabs.emitMobileSessionTabsSnapshot(tabs.storeMobileSessionSnapshot(worktreeId, snapshot))
  })
  const structuredSessionStartup = new StructuredSessionStartup({
    ensureSessionHost: (request) => chatHost.ensureStructuredAgentSessionHost(request),
    refreshPtyRecords: () => tabs.refreshMobileSessionPtyRecords(),
    continueAfterRestoration: (restoration) =>
      recovery().continueAfterStartupRestoration(restoration),
    restoreTabs: () => restoredChatTabs.restore(),
    hasCutBotMove: () => host.store?.parts.bots.hasCutMove() ?? false
  })
  const workspaceChatRecords = createWorkspaceChatRecords(deps, structuredSessionStartup)
  const surfaces = chatTabSurfaces(deps, destinations)
  const savedOrderOf = (worktreeId: string): MainSessionTabRows | undefined =>
    mainSurfaces.publisher().savedSessionTabsOf(worktreeId) ?? undefined
  const visibleChatTabs = createVisibleChatTabs(deps, surfaces, savedOrderOf)
  const chatTabPublisher = new ChatTabPublisher({
    surfaces,
    publishToPerson: (input) =>
      publishPersonChatTab(personChatTabs, input, (sessionId) =>
        localChatTabs.presentation(sessionId)
      ),
    prepareStartup: () => structuredSessionStartup.prepare(),
    restoreTabs: () => structuredSessionStartup.restoreTabs(),
    saveTab: (...tab) => windowlessTabs.save(...tab),
    savedOrderOf,
    presentationOf: (sessionId) => localChatTabs.presentation(sessionId),
    emit: (snapshot) => tabs.emitMobileSessionTabsSnapshot(snapshot)
  })
  const personChatTabs = createPersonChatTabs(deps, {
    windowlessTabs,
    chatTabPublisher,
    structuredSessionStartup
  })
  const restoredChatTabs = new RestoredChatTabs({
    startup: structuredSessionStartup,
    workspaceChatRecords,
    visibleTabs: visibleChatTabs,
    localChatTabs,
    locations: chatHost.structuredSessionLocations,
    getPublication: () => tabs.sessionTabsPublication,
    getStore: () => host.store,
    savedAtStart: new Set(host.inputs.legacyStructuredSessionTabIds),
    hydrateSavedTabs: () => hydrateSavedTabs(deps),
    takesTabs: (workspaceId) => workspaceTakesTabs(deps, workspaceId),
    applyLayoutCommand: (command) => deps.layout().applyLayoutCommand(command),
    changeSavedTabs: (...changes) => windowlessTabs.changeMany(...changes),
    restorePersonTabs: () => personChatTabs.restore()
  })
  return {
    localChatTabs,
    personChatTabs,
    structuredSessionStartup,
    workspaceChatRecords,
    visibleChatTabs,
    chatTabPublisher
  }
}

function chatTabSurfaces(
  { tabs, tabEdits }: ChatTabsDeps,
  destinations: ChatTabDestinations
): ChatTabPublisherHost['surfaces'] & VisibleChatTabsHost['surfaces'] {
  return {
    ...destinations,
    mobileSessionTabsByWorktree: tabs.mobileSessionTabsByWorktree,
    storeMobileSessionSnapshot: (...stored) => tabs.storeMobileSessionSnapshot(...stored),
    reopenClosedMobileSessionTab: (...tab) => tabEdits.reopenClosedMobileSessionTab(...tab),
    hydrateHeadlessMobileSessionTabsFromWorkspaceSession: (...list) =>
      tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(...list)
  }
}

function createVisibleChatTabs(
  { window, host, tabs }: ChatTabsDeps,
  surfaces: VisibleChatTabsHost['surfaces'],
  savedOrderOf: VisibleChatTabsHost['savedOrderOf']
): VisibleChatTabs {
  return new VisibleChatTabs({
    surfaces,
    listeners: tabs.mobileSessionTabListeners,
    getPublication: () => tabs.sessionTabsPublication,
    getLocalSession: () => host.store?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID),
    savedOrderOf,
    reopenForAllClients: (ids) => tabs.clientSessionTabSelections.reopenManyForAllClients(ids),
    hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
    windowMissesTab: (id, tabIds) => {
      const keys = tabs.acceptedWindowSnapshots.get(id)?.rendererTabIdentityKeys
      return tabIds.some((tabId) => !keys?.has(tabId))
    }
  })
}

function createPersonChatTabs(
  { host, tabs }: ChatTabsDeps,
  {
    windowlessTabs,
    chatTabPublisher,
    structuredSessionStartup
  }: Pick<ChatTabControls, 'chatTabPublisher' | 'structuredSessionStartup'> & {
    windowlessTabs: WindowlessChatTabs
  }
): PersonChatTabs {
  return new PersonChatTabs({
    snapshots: () => tabs.mobileSessionTabsByWorktree,
    storeSnapshot: (list, snapshot) => tabs.storeMobileSessionSnapshot(list, snapshot),
    emit: (snapshot) => tabs.emitMobileSessionTabsSnapshot(snapshot),
    savedLists: () => host.store?.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION),
    saveChanges: (list, changes) => windowlessTabs.change(list, changes),
    hydrateList: (list) => tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list),
    project: (input) => chatTabPublisher.project(input),
    forgetTabs: (list, tabIds) => tabs.clientSessionTabSelections.forgetTabs(list, tabIds),
    restoring: () =>
      void structuredSessionStartup
        .restoreTabs()
        .catch((error: unknown) =>
          console.warn('[session-tabs] restoring chat tabs failed:', error)
        ),
    agents: () => host.store?.getBots() ?? []
  })
}

function createWorkspaceChatRecords(
  { host, catalog, tabs, chatHost, commands }: ChatTabsDeps,
  startup: StructuredSessionStartup
): WorkspaceChatRecords {
  return new WorkspaceChatRecords(
    {
      getStore: () => host.store,
      hasSavedRecords: () => startup.hasSavedRecords(),
      openRecords: () => host.openAgentSessionRecordStore(),
      findLocalWorktree: (worktreeId) =>
        catalog.worktreeCatalog.forHost(worktreeId, LOCAL_EXECUTION_HOST_ID) ??
        catalog.worktreeCatalog.fromId(worktreeId),
      folderOf: (workspaceId) => catalog.resolveRuntimeWorkspacePath(workspaceId).catch(() => null),
      targetOf: (worktree) => commands().runtimeFileTargets.forWorktree(worktree),
      migrateTabSelections: (worktreeIds) => tabs.migrateClientSessionTabSelections(worktreeIds)
    },
    chatHost.structuredSessionLocations
  )
}

function hydrateSavedTabs({ sessions, tabs }: ChatTabsDeps): void {
  for (const worktreeId of sessions.getKnownWorkspaceSessionWorktreeIds()) {
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
      allowAttachedWindow: true,
      onlyRuntimeOwnedTerminals: true
    })
  }
  tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession()
}
