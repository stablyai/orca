import { cleanupGate, cleanupTarget } from '../../../workspaces/removal/cleanup-gate'
import { HOST_STATE_PERSON, type TabPerson } from '../../../bots/team-share/teammate-rules'
import type { RuntimeMobileSessionTabCloseResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalClose } from '#shared/terminal/runtime/runtime-terminal-contracts'
import {
  closeInPersonTabList,
  type PersonTabListCloseHost
} from '../../session-tabs/person/person-tab-list-close'
import { recordingUserClose } from '../../session-tabs/reopen/closed-tab-reopen'
import { ExplicitTabClose } from '../../session-tabs/terminal-retirement/explicit-tab-close'
import { ExplicitClosePtyStops } from '../../session-tabs/terminal-retirement/explicit-terminal-close-pty-stops'
import { PtyTabCloseSurfaces } from '../../session-tabs/terminal-retirement/pty-tab-close-surfaces'
import { TerminalSurfaceRetirements } from '../../session-tabs/terminal-retirement/terminal-surface-retirements'
import type { RendererTerminalClose } from '../../terminal/surface/terminal-surface-close'
import { HeadlessTabClose } from './headless-tab-close'
import { ListedDocumentClose } from './listed-document-close'
import { ListedTabClose } from './listed-tab-close'
import { MainLayoutRowClose } from './main-layout-row-close'
import type {
  MobileSessionTabCloseOptions,
  MobileSessionTabCloseOutcome
} from './mobile-session-tab-close-outcome'
import {
  UnattributedSessionTabClose,
  type SessionTabCloseTarget
} from './refuse-unattributed-mobile-session-tab-close'
import { SavedTerminalClose } from './saved-terminal-close'
import type { SessionTabClosing, SessionTabClosingDeps } from './session-tab-closing-contract'
import { TabCloseRefusals } from './tab-close-refusals'
import { TerminalHandleClose } from './terminal-handle-close'
import { TerminalPaneClose } from './terminal-pane-close'
import { WindowTabClose } from './window-tab-close'

/** Closes tabs and panes for people, clients and handles, and retires the surfaces they leave. */
export class SessionTabClosingPart implements SessionTabClosing {
  readonly terminalSurfaceRetirements: TerminalSurfaceRetirements
  readonly explicitTabClose: ExplicitTabClose

  private readonly mainLayoutRowClose: MainLayoutRowClose
  private readonly unattributedTabClose: UnattributedSessionTabClose
  private readonly savedTerminals: SavedTerminalClose
  private readonly listedTabs: ListedTabClose
  private readonly handles: TerminalHandleClose

  constructor(private readonly deps: SessionTabClosingDeps) {
    const saved = new SavedTerminalClose(deps)
    const headless = new HeadlessTabClose(deps, saved)
    const panes = new TerminalPaneClose(deps, saved)
    const ptySurfaces = createPtyTabCloseSurfaces(deps)
    const stops = createExplicitCloseStops(deps, saved)

    this.savedTerminals = saved
    this.terminalSurfaceRetirements = createSurfaceRetirements(deps)
    this.unattributedTabClose = createUnattributedTabClose(deps)
    this.mainLayoutRowClose = createMainLayoutRowClose(deps, stops)
    this.explicitTabClose = createExplicitTabClose(deps, stops, saved, headless, (...close) =>
      this.closeMobileSessionTab(...close)
    )
    this.listedTabs = new ListedTabClose(deps, new TabCloseRefusals(deps, ptySurfaces), {
      saved,
      panes,
      mainRows: this.mainLayoutRowClose,
      headless,
      windowTabs: new WindowTabClose(deps, saved),
      documents: new ListedDocumentClose(deps)
    })
    this.handles = new TerminalHandleClose(deps, ptySurfaces, stops, this.explicitTabClose, {
      saved,
      panes,
      headless
    })
  }

  canSaveMainLayout(): boolean {
    return typeof this.deps.host.store?.applyLayoutCommand === 'function'
  }

  async closeMobileSessionTab(
    ...tab: [worktreeSelector: string, tabId: string, options: MobileSessionTabCloseOptions]
  ): Promise<MobileSessionTabCloseOutcome> {
    const [worktreeSelector, tabId, options] = tab
    const close = () =>
      closeInPersonTabList(this.personTabListCloseHost(), tab, (...listed) =>
        this.listedTabs.close(...listed)
      )
    // Only main-owned layouts keep a reopen stack; the window keeps its own.
    // Teammate closes are not recorded on the owner's single closed-tab stack.
    return (options?.reason ?? 'user') === 'user' && (options?.person ?? 'owner') === 'owner'
      ? recordingUserClose(this.deps.tabEdits.closedTabReopenHost(), worktreeSelector, tabId, close)
      : close()
  }

  private async closeHandle(
    handle: string,
    close: () => Promise<RuntimeTerminalClose>
  ): Promise<RuntimeTerminalClose> {
    const pty = this.deps.records.getLivePtyForHandle(handle)?.pty
    const leave =
      pty &&
      cleanupGate.admit(
        cleanupTarget(pty.worktreeId, pty.connectionId ? `ssh:${pty.connectionId}` : 'local')
      )
    try {
      return await close()
    } finally {
      leave?.()
    }
  }

  closeTerminal(handle: string): Promise<RuntimeTerminalClose> {
    return this.closeHandle(handle, () => this.handles.closeTerminal(handle))
  }

  closeTerminalTab(handle: string): Promise<RuntimeTerminalClose> {
    return this.closeHandle(handle, () => this.handles.closeTab(handle))
  }

  closeTerminalSurfaceFromRenderer(close: RendererTerminalClose): Promise<void> {
    return this.savedTerminals.closeForRenderer(close)
  }

  /** Closes a chat's tab for each person, once per list: a teammate's in their own Home closes their
   *  own tab only. `hostList` says whether one of them is the host's list, which the caller closes. */
  closeChatTabs(chat: {
    people: readonly TabPerson[]
    sessionId: string
  }): Promise<{ hostList: boolean }> {
    return this.deps.chats.personChatTabs.closeFor(chat.people, chat.sessionId)
  }

  refuseUnattributedMobileSessionTabClose(
    tabId: string,
    caller: SessionTabCloseTarget
  ): Promise<RuntimeMobileSessionTabCloseResult> {
    return this.unattributedTabClose.refuse(tabId, caller)
  }

  private personTabListCloseHost(): PersonTabListCloseHost {
    const { host, catalog, tabs, chats } = this.deps
    return {
      getBots: () => host.store?.getBots() ?? [],
      explicitWorktreeId: (selector) => catalog.getExplicitSessionWorktreeIdSelector(selector),
      resolveWorkspace: (selector) => catalog.resolveWorkspaceSelector(selector),
      hydrate: (list) => tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list),
      getRows: (list) => tabs.mobileSessionTabsByWorktree.get(list),
      closeTeammateTab: (...tab) => chats.personChatTabs.closeTeammateTab(...tab)
    }
  }
}

function createSurfaceRetirements({
  host,
  records,
  sessions,
  tabs
}: SessionTabClosingDeps): TerminalSurfaceRetirements {
  return new TerminalSurfaceRetirements({
    getStore: () => host.store,
    getSessionHostId: (worktreeId) => sessions.findSessionHostId(worktreeId),
    getTerminalHandle: (ptyId) =>
      records.handleByPtyId.get(ptyId) ?? records.terminalHandles.findForPty(ptyId) ?? undefined,
    getSnapshots: () => tabs.mobileSessionTabsByWorktree,
    getTopologyRevisions: () => records.topologyRevisionByRepo,
    storeSnapshot: (worktreeId, snapshot) => tabs.storeMobileSessionSnapshot(worktreeId, snapshot),
    notifyTabsChanged: (worktreeId) => tabs.notifyMobileSessionTabsChanged(worktreeId),
    notePaneExited: (...exit) => records.paneStarts.noteExited(...exit)
  })
}

function createPtyTabCloseSurfaces({
  host,
  records,
  sessions,
  tabs
}: SessionTabClosingDeps): PtyTabCloseSurfaces {
  return new PtyTabCloseSurfaces(
    {
      getStore: () => host.store,
      getLivePty: (handle) => records.getLivePtyForHandle(handle),
      tabWorkspaceOf: (pty) => records.tabWorkspaceOf(pty),
      getSessionHostIdsForTab: (worktreeId, tabId) =>
        sessions.sessionHostIdsOfTab(worktreeId, tabId)
    },
    tabs.mobileTerminalSurfaces,
    tabs.terminalSplitSources
  )
}

function createExplicitCloseStops(
  { records, ptyHost }: SessionTabClosingDeps,
  saved: SavedTerminalClose
): ExplicitClosePtyStops {
  return new ExplicitClosePtyStops({
    getIncarnationId: (ptyId) => records.ptysById.get(ptyId)?.incarnationId,
    getController: () => ptyHost.ptyController,
    getLivenessVerdict: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId),
    markStopRequested: (...request) => ptyHost.markPtyStopRequested(...request),
    markUnverifiable: (ptyId, reason) => ptyHost.markPtyLivenessUnverifiable(ptyId, reason),
    isTabPinned: (...tab) => saved.isTabPinned(...tab)
  })
}

function createExplicitTabClose(
  { window, records, tabs }: SessionTabClosingDeps,
  stops: ExplicitClosePtyStops,
  saved: SavedTerminalClose,
  headless: HeadlessTabClose,
  closeTab: SessionTabClosingPart['closeMobileSessionTab']
): ExplicitTabClose {
  return new ExplicitTabClose(
    {
      closeHostTab: (selector, tabId, options) =>
        closeTab(selector, tabId, { person: HOST_STATE_PERSON, ...options }),
      getNotifier: () => window.notifier,
      windowShowsTab: (tabId) => records.windowTabs.has(tabId),
      tabWorkspaceOf: (pty) => records.tabWorkspaceOf(pty),
      getPtyIdsOfTab: (...tab) => tabs.getPtyIdsForExplicitTabClose(...tab),
      getPtyIdsByTab: (worktreeId) => tabs.tabTerminals.ptyIdsByTab(worktreeId),
      isTabPinned: (...tab) => saved.isTabPinned(...tab),
      notifyWindowOfPtyClose: (pty, tabId) => headless.tellWindow(pty, tabId)
    },
    stops
  )
}

function createMainLayoutRowClose(
  { mainSurfaces, ptyHost, sessions, layout, tabs, tabEdits, host }: SessionTabClosingDeps,
  stops: ExplicitClosePtyStops
): MainLayoutRowClose {
  return new MainLayoutRowClose({
    getMainSurfaces: () => mainSurfaces.started,
    applyLayoutCommand: (command) => layout.applyLayoutCommand(command),
    stop: (...stop) => stops.stop(...stop),
    whileClosing: (ptyIds, close) => ptyHost.closingPtys.hold(stops.captureOwed(ptyIds), close),
    getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    shouldEqualizeSplits: () => host.store?.getSettings().terminalEqualizeSplits !== false,
    getRows: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
    storeRows: (...rows) => tabs.storeMobileSessionSnapshot(...rows),
    notifyRowsChanged: (worktreeId) => tabs.notifyMobileSessionTabsChanged(worktreeId),
    retirementProofOf: (...row) => tabEdits.sessionRowTerminals.retirementProofOf(...row)
  })
}

function createUnattributedTabClose({ tabs }: SessionTabClosingDeps): UnattributedSessionTabClose {
  return new UnattributedSessionTabClose({
    homeTabListOf: (person, worktreeId) => tabs.homeTabListOf(person, worktreeId),
    ownProjectedFrame: (worktreeId, clientNavigationId) =>
      tabs.clientTabLists.ownFrame(worktreeId, clientNavigationId, false, true),
    emitToClient: (frame, clientNavigationId) =>
      tabs.sessionTabsPublication.sendToClient(frame, clientNavigationId),
    republish: (worktreeId) => tabs.republishMobileSessionTabsSnapshot(worktreeId)
  })
}
