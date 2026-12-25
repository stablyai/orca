import { rebasePathInsideRoot } from '#shared/file-access/cross-platform-path'
import type {
  RuntimeMobileSessionTabActivationResult,
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabMoveResult,
  RuntimeSessionTabsReopenClosedResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { ClientTabNavigation } from '../client/navigation/client-tab-navigation'
import type { RuntimeApi } from '../parts/part-api'
import { reportClientView } from '../view-facts/reported-client-view'
import type { SessionTabProps } from './chat/structured-session-tab-rename'
import type { CreatedBrowserTabSelection } from './layout/created-browser-tab-selection'
import type { HeadlessPaneMoves } from './layout/headless-pane-move-to-new-tab'
import { createHeadlessTabEdits } from './layout/headless-tab-edit-wiring'
import type { HeadlessTerminalActivation } from './layout/headless-terminal-activation'
import { ListedTabActivation } from './layout/listed-tab-activation'
import { MainLayoutLaunchTabs } from './layout/main-layout-agent-launch-tabs'
import { SessionPaneLayoutEdits } from './layout/session-pane-layout-edits'
import { SessionTabMoves } from './layout/session-tab-moves'
import { SessionTabPropertyEdits } from './layout/session-tab-property-edits'
import { reopenClosedTab, type ClosedTabReopenHost } from './reopen/closed-tab-reopen'
import { closedTabReopenSources, type ReopenCaller } from './reopen/closed-tab-reopen-sources'
import { resolveLocalStructuredSessionSnapshotKey } from './restoration/mobile-session-structured-alias-merge'
import type {
  SESSION_TAB_EDITS_API,
  SessionTabEdits,
  SessionTabEditsDeps
} from './session-tab-edits-contract'
import { SessionRowTerminals } from './terminal-retirement/session-row-terminals'

/** What people and clients do to a tab short of closing it: activate, name, move and reopen it. */
export class SessionTabEditsPart
  implements SessionTabEdits, RuntimeApi<typeof SESSION_TAB_EDITS_API>
{
  readonly clientTabNavigation: ClientTabNavigation
  readonly sessionRowTerminals: SessionRowTerminals
  readonly mainLayoutLaunchTabs: MainLayoutLaunchTabs
  readonly headlessTerminalActivation: HeadlessTerminalActivation
  readonly headlessPaneMoves: HeadlessPaneMoves
  readonly createdBrowserTabSelection: CreatedBrowserTabSelection

  private readonly activation: ListedTabActivation
  private readonly moves: SessionTabMoves
  private readonly paneLayouts: SessionPaneLayoutEdits
  private readonly properties: SessionTabPropertyEdits

  constructor(private readonly deps: SessionTabEditsDeps) {
    this.clientTabNavigation = createClientTabNavigation(deps)
    this.sessionRowTerminals = createSessionRowTerminals(deps)
    this.mainLayoutLaunchTabs = createMainLayoutLaunchTabs(deps)
    const headless = createHeadlessTabEdits(deps, this.clientTabNavigation)
    this.headlessTerminalActivation = headless.headlessTerminalActivation
    this.headlessPaneMoves = headless.headlessPaneMoves
    this.createdBrowserTabSelection = headless.createdBrowserTabSelection
    this.activation = new ListedTabActivation(
      deps,
      this.clientTabNavigation,
      headless.headlessTerminalActivation
    )
    this.moves = new SessionTabMoves(deps, headless.headlessTabMoves, headless.tabOrder)
    this.paneLayouts = new SessionPaneLayoutEdits(deps)
    this.properties = new SessionTabPropertyEdits(deps)
  }

  notifyWorktreeFolderRenamed(repoId: string, oldWorktreeId: string, newWorktreeId: string): void {
    const { events, tabs } = this.deps
    tabs.clientSessionTabSelections.migrateWorktree(oldWorktreeId, newWorktreeId)
    events.workspaceChanges.notifyWorktreeFolderRenamed(repoId, oldWorktreeId, newWorktreeId)
    const oldRoot = splitWorktreeIdForFilesystem(oldWorktreeId)?.worktreePath
    const newRoot = splitWorktreeIdForFilesystem(newWorktreeId)?.worktreePath
    // The workspace keeps its reopen list, with paths under the new folder.
    tabs.closedTabs.rename(oldWorktreeId, newWorktreeId, (path) =>
      oldRoot && newRoot ? (rebasePathInsideRoot(path, oldRoot, newRoot) ?? path) : path
    )
  }

  reportClientView(...report: Parameters<RuntimeApi<['reportClientView']>['reportClientView']>) {
    reportClientView(this.deps, ...report)
  }

  activateMobileSessionTab(
    ...activated: Parameters<SessionTabEdits['activateMobileSessionTab']>
  ): Promise<RuntimeMobileSessionTabActivationResult> {
    return this.activation.activate(...activated)
  }

  markHeadlessBrowserSessionTabActive(
    ...page: Parameters<CreatedBrowserTabSelection['select']>
  ): Promise<void> {
    return this.createdBrowserTabSelection.select(...page)
  }

  moveMobileSessionTab(
    worktreeSelector: string,
    move: RuntimeMobileSessionTabMove
  ): Promise<RuntimeMobileSessionTabMoveResult> {
    return this.moves.move(worktreeSelector, move)
  }

  updateMobileSessionPaneLayout(
    ...edit: Parameters<SessionPaneLayoutEdits['update']>
  ): Promise<{ updated: true }> {
    return this.paneLayouts.update(...edit)
  }

  setMobileSessionTabProps(
    worktreeSelector: string,
    props: SessionTabProps
  ): Promise<{ updated: true }> {
    return this.properties.set(worktreeSelector, props)
  }

  /** Of the host's list: a teammate's own list reopens its tabs where they open. */
  reopenClosedMobileSessionTab(worktreeId: string, tabId: string): void {
    this.deps.tabs.clientSessionTabSelections.reopenForAllClients(worktreeId, tabId)
  }

  /** Reopens the newest user-closed tab main recorded for the workspace. */
  async reopenClosedSessionTab(
    worktree: string,
    caller: ReopenCaller = { person: 'owner' }
  ): Promise<RuntimeSessionTabsReopenClosedResult> {
    return reopenClosedTab(this.closedTabReopenHost(caller), worktree, caller.pairedDeviceId)
  }

  closedTabReopenHost(caller: ReopenCaller = { person: 'owner' }): ClosedTabReopenHost {
    return closedTabReopenSources(this.deps, this.clientTabNavigation, caller)
  }
}

function createClientTabNavigation({
  tabs,
  sessions
}: Pick<SessionTabEditsDeps, 'tabs' | 'sessions'>): ClientTabNavigation {
  return new ClientTabNavigation({
    getSelections: () => tabs.clientSessionTabSelections,
    tabListOf: (...client) => tabs.sessionTabListOwners.listNameOf(...client),
    getListeners: () => tabs.mobileSessionTabListeners,
    getListenersOf: (worktreeId) => tabs.mobileSessionTabListeners.select(worktreeId),
    createDelivery: (list) => tabs.sessionTabsPublication.createDelivery(list),
    emitToClient: (...frame) => tabs.sessionTabsPublication.sendToClient(...frame),
    withHolds: (...frame) => tabs.withSessionTabsHolds(...frame),
    readListOfClient: (...client) => tabs.clientTabLists.readFor(...client),
    resolveChatRowsKey: (worktreeId) =>
      resolveLocalStructuredSessionSnapshotKey(
        tabs.mobileSessionTabsByWorktree,
        (id) => sessions.workspaceSessions.tryGetHostId(id),
        worktreeId
      )
  })
}

function createSessionRowTerminals({
  records,
  sessions,
  tabs
}: Pick<SessionTabEditsDeps, 'records' | 'sessions' | 'tabs'>): SessionRowTerminals {
  return new SessionRowTerminals({
    findPty: (...row) => tabs.findPtyForMobileTerminalTab(...row),
    handleOfPty: (ptyId) =>
      records.handleByPtyId.get(ptyId) ?? records.terminalHandles.findForPty(ptyId),
    leafPtyIdsOf: (row) => tabs.getMobileTerminalLeafPtyIds(row),
    paneKeyOf: (row) => tabs.getMobileTerminalPaneKey(row),
    getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId)
  })
}

function createMainLayoutLaunchTabs({
  window,
  host,
  sessions,
  layout
}: Pick<SessionTabEditsDeps, 'window' | 'host' | 'sessions' | 'layout'>): MainLayoutLaunchTabs {
  return new MainLayoutLaunchTabs({
    getStore: () => host.store,
    getHostIdOfTab: (...tab) => sessions.sessionHostIdOfTab(...tab),
    getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    applyLayoutCommand: (command) => layout.applyLayoutCommand(command),
    getNotifier: () => window.notifier,
    hasAuthoritativeWindow: () => window.hasAuthoritativeWindow()
  })
}
