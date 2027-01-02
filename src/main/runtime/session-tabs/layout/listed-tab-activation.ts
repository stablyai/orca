import type { RuntimeNavigationTarget } from '#shared/remote-runtime/session-graph/runtime-navigation'
import { navigationTargetsHost } from '#shared/remote-runtime/session-graph/runtime-navigation'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabActivationResult,
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { isAutomaticTabActivation } from '#shared/workspace-layout/tab-groups/tab-activation-intent'
import { isWorktreeTerminalsSleepingError } from '#shared/workspace/lifecycle/workspace-sleep'
import { isAgentLaunchHoldingPane } from '../../../agent-launch/agent-launch-pane-attachment'
import { nextExplicitPickSeq } from '../../client/navigation/client-session-tab-selection'
import type { ClientTabNavigation } from '../../client/navigation/client-tab-navigation'
import type { MobileSessionTabActivationOptions } from '../../session-lifecycle/projection/mobile-session-tab-activation-options'
import { sleptPaneAwaitsWake } from '../../session-lifecycle/projection/slept-workspace-wake'
import { recordShownTerminalUserOpen } from '../../terminal/lifecycle/run-terminal-client-use'
import { resolveChatTabActivation } from '../chat/agent-session-tab-identity'
import { toWireTabList, toWireWorkspaceId, windowOwns } from '../person/person-workspace-target'
import type { SessionTabEditsDeps } from '../session-tab-edits-contract'
import { findAddressedSessionTab } from './addressed-session-tab'
import { selectMobileSessionTab } from './mobile-session-tab-selection'
import {
  type HeadlessTerminalActivation,
  isHeadlessTerminalRow
} from './headless-terminal-activation'

type SessionTab = RuntimeMobileSessionTabsSnapshot['tabs'][number]

/** One client's activate, once the tab it names is found. */
type Activation<Tab extends SessionTab = SessionTab> = {
  readonly worktreeId: string
  readonly snapshot: RuntimeMobileSessionTabsSnapshot
  readonly tab: Tab
  /** The client named the tab's outer id, which stands for whichever of its panes it shows. */
  readonly namesWholeTab: boolean
  readonly opts: MobileSessionTabActivationOptions
  readonly navigation: RuntimeNavigationTarget
  readonly targetsHost: boolean
  readonly automatic: boolean
}

/** Shows a tab to the client that asks, on the host's screen too when it navigates that, and starts its terminal. */
export class ListedTabActivation {
  constructor(
    private readonly deps: Pick<
      SessionTabEditsDeps,
      | 'window'
      | 'host'
      | 'records'
      | 'catalog'
      | 'ptyHost'
      | 'sessions'
      | 'browser'
      | 'tabs'
      | 'restoredPanes'
      | 'resume'
    >,
    private readonly clientNavigation: ClientTabNavigation,
    private readonly headlessActivation: HeadlessTerminalActivation
  ) {}

  /** A teammate's activate in their agent's Home picks the tab in their own workspace, answered as
   *  their Home (`toWireTabList`). */
  async activate(
    worktreeSelector: string,
    tabId: string,
    leafId: string | undefined,
    opts: MobileSessionTabActivationOptions
  ): Promise<RuntimeMobileSessionTabActivationResult> {
    const { catalog, tabs } = this.deps
    const worktreeId =
      catalog.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await catalog.resolveWorkspaceSelector(worktreeSelector)).id
    const list = tabs.personTabListOf(opts.person, worktreeId)
    const selector = list === worktreeId ? worktreeSelector : `id:${list}`
    return toWireTabList(await this.activateInList(selector, tabId, leafId, opts)).frame
  }

  private async activateInList(
    worktreeSelector: string,
    tabId: string,
    leafId: string | undefined,
    opts: MobileSessionTabActivationOptions
  ): Promise<RuntimeMobileSessionTabActivationResult> {
    const { catalog, tabs, ptyHost, restoredPanes, browser } = this.deps
    // Prefer the admission timestamp/sequence so delayed preparation never outranks a later pick.
    const requestedAt = opts.requestedAt ?? Date.now()
    const requestedSeq = opts.requestedSeq ?? nextExplicitPickSeq()
    const askedWorktreeId =
      catalog.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await catalog.resolveWorkspaceSelector(worktreeSelector)).id
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(askedWorktreeId)
    await tabs.refreshMobileSessionPtyRecords(askedWorktreeId)
    // Why: the renderer can publish the host's spelling while inventory refresh is pending.
    const worktreeId =
      catalog.getExplicitSessionWorktreeIdSelector(worktreeSelector) ?? askedWorktreeId
    const readRun =
      tabs.readRuns.read(opts.clientNavigationId, tabId) ??
      tabs.viewedHome.read(opts.clientNavigationId, worktreeId, tabId)
    if (readRun) {
      opts.beforeActivate?.({
        sessionId: readRun.sessionId,
        worktreeId: toWireWorkspaceId(worktreeId)
      })
      const list = await tabs.getMobileSessionTabsForWorktree(worktreeId, undefined, {
        includeAgentSenders: opts.includeAgentSenders
      })
      return this.clientNavigation.apply(list, tabId, 'caller', opts.clientNavigationId)
    }
    let activation = this.find(worktreeId, tabId, leafId, opts)
    // A chat can be listed before its queued open creates the group entry that holds its selection.
    const saving =
      activation.targetsHost &&
      activation.tab.type === 'agent-session' &&
      tabs.queueChatTabChanges.pendingOpenIn(worktreeId)
    if (saving) {
      await saving
      activation = this.find(worktreeId, tabId, leafId, opts)
    }
    const { tab } = activation
    this.checkWithCaller(activation, tab)

    if (!isTerminal(activation)) {
      if (tab.type === 'browser' && tab.browserPageId) {
        await browser.serveBrowserTabs.start(worktreeId, tab.browserPageId)
      }
      this.focusNonTerminal(activation)
      const current = await this.readList(activation)
      this.checkWithCaller(
        activation,
        current.tabs.find((candidate) => candidate.id === tab.id),
        current.worktree
      )
      return this.show(activation, current, tab.id, requestedAt, requestedSeq)
    }

    if (!activation.automatic) {
      // An open during a sleep waits it out, so main's record decides, not a terminal being stopped.
      await ptyHost.terminalLeases.settleSleep(worktreeId)
    }
    const { startsHere, heldByRemoval } = this.decideStart(activation)
    if (startsHere) {
      const pane = paneOf(activation)
      let startupCwdFallback: RuntimeMobileSessionTabActivationResult['startupCwdFallback']
      try {
        const started = await restoredPanes().ensureRestoredPaneStarted(
          pane,
          startTrigger(activation)
        )
        // An exited window-tab start stays exited: the phone opens the tab, nothing runs again.
        if (started === null && !restoredPanes().paneStarter().isSpent(pane)) {
          throw new Error('tab_not_found')
        }
        startupCwdFallback = started?.startupCwdFallback
      } catch (error) {
        // The host may sleep this worktree while the probe waits for its spawn lock; the tab still shows.
        if (!activation.automatic || !isWorktreeTerminalsSleepingError(error)) {
          throw error
        }
      }
      this.recordUserOpen(activation, tab.id)
      const shown = this.show(
        activation,
        await this.readList(activation),
        tab.id,
        requestedAt,
        requestedSeq
      )
      return startupCwdFallback ? { ...shown, startupCwdFallback } : shown
    }

    const callersList = await tabs.getMobileSessionTabsForWorktree(
      worktreeId,
      opts.clientNavigationId,
      { includeAgentSenders: false }
    )
    const pane = paneToShow(activation, callersList)
    this.recordUserOpen(activation, pane.id)
    if (activation.targetsHost && !heldByRemoval) {
      this.focusTerminal(activation, pane)
    }
    return this.show(
      activation,
      await this.readList(activation),
      pane.id,
      requestedAt,
      requestedSeq
    )
  }

  private find(
    worktreeId: string,
    requestedTabId: string,
    leafId: string | undefined,
    opts: MobileSessionTabActivationOptions
  ): Activation {
    const snapshot = this.deps.tabs.mobileSessionTabsByWorktree.get(worktreeId)
    const tabId = resolveChatTabActivation(snapshot?.tabs ?? [], requestedTabId)
    const tab = leafId
      ? findPane(snapshot?.tabs, tabId, leafId)
      : findAddressedSessionTab(snapshot?.tabs, tabId)
    if (!snapshot || !tab) {
      throw new Error('tab_not_found')
    }
    const navigation = opts.navigation ?? (opts.notifyClients === false ? 'caller' : 'all')
    return {
      worktreeId,
      snapshot,
      tab,
      namesWholeTab: tab.id !== tabId && !leafId,
      opts,
      navigation,
      targetsHost: navigationTargetsHost(navigation),
      automatic: isAutomaticTabActivation(opts.intent)
    }
  }

  /** The check reads the workspace the caller names: a teammate's own is their Home. */
  private checkWithCaller(
    { opts, worktreeId }: Activation,
    tab: { type: string; sessionId?: string } | undefined,
    listedIn = worktreeId
  ): void {
    opts.beforeActivate?.({
      sessionId: tab?.type === 'agent-session' ? tab.sessionId : undefined,
      worktreeId: toWireWorkspaceId(listedIn)
    })
  }

  /** Whether opening the pane starts its terminal here, rather than in a window that shows it. */
  private decideStart(activation: Activation<RuntimeMobileSessionTerminalTab>): {
    startsHere: boolean
    heldByRemoval: boolean
  } {
    const { window, ptyHost, sessions, resume } = this.deps
    const { worktreeId, tab, snapshot, automatic, targetsHost } = activation
    const pane = paneOf(activation)
    const needsStart = this.needsStart(activation)
    const heldByRemoval =
      automatic && needsStart && sessions.isRemovingTabWorkspace(worktreeId, pane.tabId)
    const startsHere =
      needsStart &&
      !heldByRemoval &&
      // Explicit tab opens wake slept panes (#11598); refuse only automatic probes.
      (!automatic ||
        (!resume().paneOwnedResume.isDeliberatelyParkedPane(worktreeId, tab) &&
          !ptyHost.terminalLeases.isSleepHeld(worktreeId))) &&
      // An early launch tab waits for its launch's own spawn; a failed launch's pane, for a Restart.
      !isAgentLaunchHoldingPane(worktreeId, { kind: 'pane', ...pane }) &&
      // Serve-created/restored tabs may lack renderer adoption; start them here even when phone-only navigation leaves the desktop's focus alone.
      (!targetsHost ||
        !windowOwns(worktreeId) ||
        !window.notifier ||
        isHeadlessTerminalRow(snapshot, tab))
    return { startsHere, heldByRemoval }
  }

  /** Read after the sleep settles: a terminal it stopped meanwhile no longer reads ready. */
  private needsStart(activation: Activation<RuntimeMobileSessionTerminalTab>): boolean {
    const { tabs, sessions, records } = this.deps
    const { worktreeId, tab, snapshot } = activation
    const listed = tabs
      .toMobileSessionTabsResult(snapshot)
      .tabs.find((candidate) => candidate.type === 'terminal' && candidate.id === tab.id)
    const session = sessions.getWorkspaceSessionForWorktree(worktreeId)
    return (
      listed?.type === 'terminal' &&
      // A window may still list a slept pane's stopped terminal: main's own record decides.
      (listed.status !== 'ready' ||
        sleptPaneAwaitsWake(session, paneOf(activation), records.ptysById))
    )
  }

  private recordUserOpen({ automatic, worktreeId }: Activation, tabId: string): void {
    if (!automatic) {
      const { records, tabs } = this.deps
      recordShownTerminalUserOpen({ records, tabs }, worktreeId, tabId)
    }
  }

  private focusTerminal(
    { worktreeId, snapshot }: Activation,
    pane: RuntimeMobileSessionTerminalTab
  ): void {
    const { notifier } = this.deps.window
    if (windowOwns(worktreeId) && notifier) {
      notifier.focusTerminal(pane.parentTabId, worktreeId, pane.leafId)
      return
    }
    if (!pane.isActive && this.headlessActivation.appliesTo(snapshot, pane)) {
      this.headlessActivation.activate(worktreeId, snapshot, pane)
    }
  }

  private focusNonTerminal({ targetsHost, worktreeId, tab, snapshot }: Activation): void {
    if (!targetsHost) {
      return
    }
    const { window, tabs } = this.deps
    if (windowOwns(worktreeId) && (window.notifier || window.hasAuthoritativeWindow())) {
      window.notifier?.focusEditorTab(tab.id, worktreeId)
    } else if (tab.type === 'agent-session') {
      tabs.savedHeadlessTabs.setActiveChat(worktreeId, tab)
      if (!tab.isActive) {
        tabs.publishSessionTabs(worktreeId, {
          ...selectMobileSessionTab(snapshot, tab),
          snapshotVersion: snapshot.snapshotVersion + 1
        })
      }
    }
  }

  private readList({ worktreeId, opts }: Activation): Promise<RuntimeMobileSessionTabsResult> {
    return this.deps.tabs.getMobileSessionTabsForWorktree(worktreeId, undefined, {
      includeAgentSenders: opts.includeAgentSenders
    })
  }

  private show(
    { navigation, opts, automatic }: Activation,
    list: RuntimeMobileSessionTabsResult,
    tabId: string,
    requestedAt: number,
    requestedSeq: number
  ): RuntimeMobileSessionTabActivationResult {
    const selectedAt =
      !automatic && opts.person === 'owner' && !opts.watched ? requestedAt : undefined
    return this.clientNavigation.apply(
      list,
      tabId,
      navigation,
      opts.clientNavigationId,
      false,
      undefined,
      selectedAt !== undefined ? { selectedAt, seq: requestedSeq } : undefined
    )
  }
}

function isTerminal(
  activation: Activation
): activation is Activation<RuntimeMobileSessionTerminalTab> {
  return activation.tab.type === 'terminal'
}

function findPane(
  rows: readonly SessionTab[] | undefined,
  tabId: string,
  leafId: string
): SessionTab | undefined {
  const direct = rows?.find((candidate) => candidate.id === tabId)
  if (direct?.type === 'terminal' && direct.leafId === leafId) {
    return direct
  }
  return rows?.find(
    (candidate) =>
      candidate.type === 'terminal' &&
      candidate.parentTabId === tabId &&
      candidate.leafId === leafId
  )
}

function paneOf({ worktreeId, tab }: Activation<RuntimeMobileSessionTerminalTab>) {
  return { worktreeId, tabId: tab.parentTabId, leafId: tab.leafId }
}

function startTrigger({
  snapshot,
  tab,
  automatic,
  targetsHost,
  opts
}: Activation<RuntimeMobileSessionTerminalTab>) {
  const targetGroupId = snapshot.tabGroups?.find((group) =>
    group.tabOrder.includes(tab.parentTabId)
  )?.id
  return {
    automatic,
    targetsHost,
    targetGroupId,
    // An explicit tab open is the user's act; an automatic probe never starts a stopped distro.
    ...(automatic ? {} : { wslUserAct: true as const }),
    // Only a user's open carries the client's saved conversation (#9827).
    ...(!automatic && opts.resumeHint ? { resumeHint: opts.resumeHint } : {})
  }
}

/** The pane the client already shows of the tab it names, else the row found for it. */
function paneToShow(
  { tab, namesWholeTab }: Activation<RuntimeMobileSessionTerminalTab>,
  callersList: RuntimeMobileSessionTabsResult
): RuntimeMobileSessionTerminalTab {
  if (!namesWholeTab) {
    return tab
  }
  const shown = callersList.tabs.find(
    (candidate): candidate is Extract<typeof candidate, { type: 'terminal' }> =>
      candidate.type === 'terminal' &&
      candidate.parentTabId === tab.parentTabId &&
      candidate.isActive
  )
  return shown ?? tab
}
