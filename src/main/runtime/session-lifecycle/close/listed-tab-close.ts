import type { TerminalCloseMatch } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import { captureTerminalStop } from './closed-tab-terminal'
import type { HeadlessTabClose, HeadlessTabCloseOptions } from './headless-tab-close'
import type { ListedDocumentClose } from './listed-document-close'
import type { MainLayoutRowClose } from './main-layout-row-close'
import {
  committedMobileSessionTabClose,
  delegatedMobileSessionTabClose,
  refusedMobileSessionTabClose,
  type MobileSessionTabCloseOptions,
  type MobileSessionTabCloseOutcome
} from './mobile-session-tab-close-outcome'
import type { SavedTerminalClose } from './saved-terminal-close'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'
import {
  isListed,
  isDocument,
  isUserClose,
  type AuthorizedSurface,
  type TabCloseAsk,
  type TabCloseRefusals,
  type TerminalAsk
} from './tab-close-refusals'
import type { TerminalPaneClose } from './terminal-pane-close'
import { answersTabCloses, type WindowTabClose } from './window-tab-close'

/** Closes a tab of the list a selector names, through whichever of main, a window or neither holds it. */
export class ListedTabClose {
  constructor(
    private readonly deps: Pick<
      SessionTabClosingDeps,
      'window' | 'records' | 'catalog' | 'sessions' | 'browser' | 'tabs'
    >,
    private readonly refusals: TabCloseRefusals,
    private readonly closes: {
      readonly saved: SavedTerminalClose
      readonly panes: TerminalPaneClose
      readonly mainRows: MainLayoutRowClose
      readonly headless: HeadlessTabClose
      readonly windowTabs: WindowTabClose
      readonly documents: ListedDocumentClose
    }
  ) {}

  async close(
    worktreeSelector: string,
    tabId: string,
    options: MobileSessionTabCloseOptions
  ): Promise<MobileSessionTabCloseOutcome> {
    const { window, catalog, browser, tabs } = this.deps
    const { refusals } = this
    const rendererFence = options.clientNavigationId
      ? window.graphAuthority.captureRendererFence()
      : undefined
    const worktreeId =
      catalog.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await catalog.resolveWorkspaceSelector(worktreeSelector)).id
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    const observedPtyIds = await tabs.refreshMobileSessionPtyRecords()
    if (rendererFence !== undefined) {
      window.graphAuthority.assertRendererFence(rendererFence)
    }
    tabs.pairedRendererTerminals.restoreLive(worktreeId)

    const unfounded = refusals.refuseUnfounded(worktreeId, options, observedPtyIds)
    if (unfounded) {
      return unfounded
    }
    const ask = refusals.read(worktreeId, tabId, options, observedPtyIds)
    if (!isListed(ask)) {
      return this.mayBeSavedPage(ask) &&
        (await browser.savedBrowserTabClose.close(worktreeId, tabId, options.force))
        ? this.committed(worktreeId, [tabId])
        : refusals.answerAbsent(ask)
    }
    const expectedTerminal = refusals.expectedTerminal(ask)
    if (expectedTerminal === null) {
      return refusals.refuseStaleTerminal(worktreeId)
    }
    if (isDocument(ask)) {
      const { closed, declined } = this.closes.documents.start(ask)
      return (await closed) ? this.committed(worktreeId, [ask.tab.id]) : declined
    }

    try {
      return await this.closeTerminal(ask, expectedTerminal)
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === 'stale-terminal' ||
          (expectedTerminal && error.message === 'terminal_pane_owner_changed'))
      ) {
        return refusals.refuseStaleTerminal(worktreeId)
      }
      throw error
    }
  }

  private async closeTerminal(
    ask: TerminalAsk,
    expectedTerminal: TerminalCloseMatch | undefined
  ): Promise<MobileSessionTabCloseOutcome> {
    const { window } = this.deps
    const { refusals } = this
    const { panes, mainRows, headless } = this.closes
    const { worktreeId, tabId, options, observedPtyIds, snapshot, tab } = ask
    const closesTab = this.closesWholeTab(ask)
    const closedIds = closesTab ? idsOfTerminalTab(snapshot, tab.parentTabId) : [tab.id]
    const echoRefusal = isUserClose(options.reason) ? null : refusals.refuseEcho(ask, closesTab)
    if (echoRefusal) {
      return echoRefusal
    }
    const stop = captureTerminalStop(
      this.deps.records,
      tab.parentTabId,
      expectedTerminal,
      options.expectedTerminalHandle
    )
    const stillCurrent = (wholeTab: boolean) => {
      const latest = refusals.read(worktreeId, tabId, options, observedPtyIds)
      if (!isListed(latest) || isDocument(latest) || latest.tab.id !== tab.id || !stop?.canStop()) {
        return false
      }
      if (
        wholeTab &&
        latest.snapshot.tabs.some(
          (row) =>
            row.type === 'terminal' &&
            row.parentTabId === tab.parentTabId &&
            row.leafId !== tab.leafId
        )
      ) {
        return false
      }
      if (wholeTab && expectedTerminal) {
        const saved =
          this.deps.sessions.getWorkspaceSessionForWorktree(worktreeId)?.remoteSessionIdsByTabId?.[
            tab.parentTabId
          ]
        if (saved && saved !== expectedTerminal.ptyId && parseAppSshPtyId(saved)) {
          return false
        }
      }
      const current = refusals.expectedTerminal(latest)
      return (
        current?.ptyId === expectedTerminal?.ptyId &&
        current?.incarnationId === expectedTerminal?.incarnationId
      )
    }
    const main = await mainRows.close(
      worktreeId,
      tabId,
      tab,
      options,
      stop && { ...stop, stillCurrent }
    )
    if (main === 'stale-terminal' || (!main && expectedTerminal && !stillCurrent(closesTab))) {
      return refusals.refuseStaleTerminal(worktreeId)
    }
    if (main) {
      return this.committed(worktreeId, closedIds)
    }
    if (!closesTab) {
      await panes.closeListed(worktreeId, tab, expectedTerminal)
      return this.committed(worktreeId, closedIds)
    }
    const headlessClose = this.headlessCloseOptions(ask)
    if (headlessClose) {
      await headless.close(worktreeId, snapshot, tab, { ...headlessClose, stop })
      headless.tellWindow(worktreeId, tab.parentTabId, expectedTerminal)
      return this.committed(worktreeId, closedIds)
    }
    const { notifier } = window
    if (!windowOwns(worktreeId) || !answersTabCloses(notifier)) {
      return expectedTerminal
        ? refusedMobileSessionTabClose('retirement-owner')
        : this.leaveToWindow(ask)
    }
    const windowClose = this.closes.windowTabs.begin(notifier, ask, stop)
    try {
      await windowClose.ask()
    } finally {
      windowClose.release()
    }
    if (!windowClose.isSameTab()) {
      return refusals.refuseStaleTerminal(worktreeId)
    }
    const leftover = windowClose.findLeftover()
    if (leftover) {
      await headless.close(worktreeId, leftover.snapshot, leftover.row, {
        stop,
        // The renderer may already have durably removed it.
        allowMissingPersistedTab: true,
        force: options.force,
        ...authorizedPtyOf(refusals.resolveAuthority(options))
      })
      headless.tellWindow(worktreeId, tab.parentTabId, expectedTerminal)
    } else if (windowClose.isStillSaved()) {
      // Cover acknowledged tabs absent from renderer inventory; concurrent durable removal is idempotent.
      await this.closes.saved.close(
        worktreeId,
        { kind: 'tab', tabId: tab.parentTabId },
        { allowMissing: true, force: options.force }
      )
    }
    if (!windowClose.isSameTab()) {
      return refusals.refuseStaleTerminal(worktreeId)
    }
    this.releaseTab(ask)
    return this.committed(worktreeId, closedIds)
  }

  private mayBeSavedPage({ worktreeId, options }: TabCloseAsk): boolean {
    return (
      options.expectedTerminalHandle === undefined &&
      options.expectedPtyCloseAuthority === undefined &&
      (!windowOwns(worktreeId) || !this.deps.window.notifier?.closeSessionTab) &&
      isUserClose(options.reason)
    )
  }

  private committed(
    worktreeId: string,
    closedTabIds: readonly string[]
  ): MobileSessionTabCloseOutcome {
    const { clientSessionTabSelections } = this.deps.tabs
    return committedMobileSessionTabClose(clientSessionTabSelections, worktreeId, closedTabIds)
  }

  /** Wire parent::leaf names a pane; parent names its tab. */
  private closesWholeTab({ worktreeId, tabId, tab }: TerminalAsk): boolean {
    const resolution = this.closes.panes.resolveTarget(
      worktreeId,
      tab.id === tabId
        ? { kind: 'pane', tabId: tab.parentTabId, leafId: tab.leafId }
        : { kind: 'tab', tabId: tab.parentTabId }
    )
    return resolution === 'tab' || resolution === 'last-pane'
  }

  /** How main closes the tab itself; null when the window that lists it must. */
  private headlessCloseOptions(ask: TerminalAsk): HeadlessTabCloseOptions | null {
    const { window, records, sessions } = this.deps
    const { worktreeId, tab, options, authorized } = ask
    const { force, reason, localPtyTeardownOwnedExternally } = options
    // Headless parents need local kill/de-persist or relay acknowledgments resurrect them; renderer-owned parents retain its pin guard/durable close.
    if (!records.windowTabs.has(tab.parentTabId)) {
      return {
        allowMissingPersistedTab: Boolean(authorized),
        force,
        reason,
        killPtys: localPtyTeardownOwnedExternally !== true && isUserClose(reason),
        ...authorizedPtyOf(authorized)
      }
    }
    if (windowOwns(worktreeId) && answersTabCloses(window.notifier)) {
      return null
    }
    // Notifiers without acknowledged relay may offer raw close only; runtime parents still need kill and de-persist.
    return !window.notifier?.closeTerminal ||
      sessions.sessionPtyOwnership.isRuntimeOwnedHeadlessTab(worktreeId, tab)
      ? { force, ...authorizedPtyOf(authorized) }
      : null
  }

  private leaveToWindow(ask: TerminalAsk): MobileSessionTabCloseOutcome {
    this.deps.window.notifier?.closeTerminal(ask.tab.parentTabId, ask.worktreeId)
    this.releaseTab(ask)
    return delegatedMobileSessionTabClose()
  }

  private releaseTab({ worktreeId, snapshot, tab }: TerminalAsk): void {
    this.deps.sessions.sessionPtyOwnership.releaseTab(worktreeId, snapshot, tab.parentTabId)
  }
}

function authorizedPtyOf(
  authorized: AuthorizedSurface
): Pick<HeadlessTabCloseOptions, 'authorizedPty'> {
  return authorized ? { authorizedPty: authorized.pty } : {}
}

function idsOfTerminalTab(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  parentTabId: string
): string[] {
  return snapshot.tabs.flatMap((row) =>
    row.type === 'terminal' && row.parentTabId === parentTabId ? [row.id, row.parentTabId] : []
  )
}
