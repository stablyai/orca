import { ProviderSessionHolders, rowsReportResumeHold } from './agent-session-resume-ownership'
import { PaneOwnedResume } from './pane-owned-resume'
import { ClientTabNavigation } from '../../client/navigation/client-tab-navigation'
import {
  isHeadlessTerminalRow,
  type HeadlessTerminalActivation
} from '../../session-tabs/layout/headless-terminal-activation'
import type { OrcaRuntimeWithCreateMobileSessionTerminal as MobileTerminalStartup } from '../../terminal/launch/mobile-terminal-create'
import type { OrcaRuntimeWithMarkPtyLivenessUnverifiable as PtyExitFloor } from '../../terminal/layout/terminal-input-floor'
import { AgentSessionResumeClaims } from './agent-session-resume-claims'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as MobileSessionPublication } from '../../session-tabs/publication/session-tabs-change-publication'
import { resolveLocalStructuredSessionSnapshotKey } from '../../session-tabs/restoration/mobile-session-structured-alias-merge'
import {
  toWireTabList,
  toWireWorkspaceId,
  windowOwns
} from '../../session-tabs/person/person-workspace-target'
import type { MobileSessionTabActivationOptions } from './mobile-session-tab-activation-options'
import { findAddressedSessionTab } from '../../session-tabs/layout/addressed-session-tab'
import type { OrcaRuntimeWithStopTerminalsForWorktree as WorktreeTerminalStop } from '../../terminal/stop/worktree-terminal-stop'
import { OrcaRuntimeWithRestoredPaneStart } from './restored-pane-materialize'
import { isAgentLaunchHoldingPane } from '../../../agent-launch/agent-launch-pane-attachment'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeMobileSessionTabActivationResult
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { navigationTargetsHost } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import { isAutomaticTabActivation } from '../../../../shared/workspace-layout/tab-groups/tab-activation-intent'
import { isWorktreeTerminalsSleepingError } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { sleptPaneAwaitsWake } from './slept-workspace-wake'

import { paneHoldsSession } from '../../terminal/surface/main-terminal-surfaces'
import { recordShownTerminalUserOpen } from '../../terminal/lifecycle/run-terminal-client-use'
import { resolveChatTabActivation } from '../../session-tabs/chat/agent-session-tab-identity'
export abstract class OrcaRuntimeWithMobileSessionTabActivation extends OrcaRuntimeWithRestoredPaneStart {
  protected abstract toMobileSessionTabsResult(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsResult

  protected abstract isWorktreeTerminalSleepHeld(
    ...args: Parameters<WorktreeTerminalStop['isWorktreeTerminalSleepHeld']>
  ): ReturnType<WorktreeTerminalStop['isWorktreeTerminalSleepHeld']>
  protected abstract settleWorktreeTerminalSleep(
    ...args: Parameters<WorktreeTerminalStop['settleWorktreeTerminalSleep']>
  ): ReturnType<WorktreeTerminalStop['settleWorktreeTerminalSleep']>
  protected abstract resolveMobileSessionResumeCommand(
    ...args: Parameters<MobileTerminalStartup['resolveMobileSessionResumeCommand']>
  ): ReturnType<MobileTerminalStartup['resolveMobileSessionResumeCommand']>
  abstract subscribeToPtyExit(
    ...args: Parameters<PtyExitFloor['subscribeToPtyExit']>
  ): ReturnType<PtyExitFloor['subscribeToPtyExit']>
  protected abstract readonly headlessTerminalActivation: HeadlessTerminalActivation
  protected abstract override createMobileSessionTabsDelivery(
    ...args: Parameters<MobileSessionPublication['createMobileSessionTabsDelivery']>
  ): ReturnType<MobileSessionPublication['createMobileSessionTabsDelivery']>
  protected abstract emitMobileSessionTabsSnapshotToClient(
    ...args: Parameters<MobileSessionPublication['emitMobileSessionTabsSnapshotToClient']>
  ): ReturnType<MobileSessionPublication['emitMobileSessionTabsSnapshotToClient']>

  protected readonly agentSessionResumeClaims = new AgentSessionResumeClaims({
    reported: (hold) =>
      rowsReportResumeHold(
        this.getAgentRowsForProviderSession(hold.agent, hold.providerSession),
        hold
      ),
    watchExit: (ptyId, onExit) => this.subscribeToPtyExit(ptyId, onExit),
    watchReports: (onChange) =>
      this.subscribeAgentProviderSessionChangesFn?.(onChange) ?? (() => {})
  })

  protected readonly providerSessionHolders = new ProviderSessionHolders({
    getRowsForSession: (agent, session) => this.getAgentRowsForProviderSession(agent, session),
    capturePaneOf: () => this.captureTerminalPaneReader(),
    getPtys: () => this.ptysById,
    paneHoldsSession: (paneKey, panePtyIds) =>
      paneHoldsSession(this, paneKey, panePtyIds, (ptyId) => this.isPtyKnownExited(ptyId)),
    getAgentPresenceCheck: () => this.checkHookAgentPresenceFn
  })

  protected readonly paneOwnedResume = new PaneOwnedResume(
    {
      getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      getPaneRows: (paneKey) => this.getAgentProviderSessionRowsForPaneFn?.(paneKey) ?? [],
      readPaneAgentIdentity: (paneKey, record) => this.readPaneAgentIdentity(paneKey, record),
      mainHoldsSleptPane: (...pane) => this.mainHoldsSleptPane(...pane),
      resolveLaunchScope: (selector) => this.resolveTerminalWorkspaceLaunchScope(selector),
      resolveResumeCommand: (...resume) => this.resolveMobileSessionResumeCommand(...resume),
      sessionEditsOf: (worktreeId) => {
        const hostId = this.getWorkspaceSessionHostIdForWorktree(worktreeId)
        return (edit) => this.commitWorkspaceSessionEdit(hostId, edit)
      }
    },
    this.agentSessionResumeClaims,
    this.providerSessionHolders
  )

  readonly clientTabNavigation = new ClientTabNavigation({
    getSelections: () => this.clientSessionTabSelections,
    tabListOf: (...client) => this.sessionTabListOwners.listNameOf(...client),
    getListeners: () => this.mobileSessionTabListeners,
    getListenersOf: (worktreeId) => this.selectMobileSessionTabsListeners(worktreeId),
    createDelivery: (list) => this.createMobileSessionTabsDelivery(list),
    emitToClient: (...frame) => this.emitMobileSessionTabsSnapshotToClient(...frame),
    withHolds: (...frame) => this.withSessionTabsHolds(...frame),
    readListOfClient: (...client) => this.clientTabLists.readFor(...client),
    resolveChatRowsKey: (worktreeId) =>
      resolveLocalStructuredSessionSnapshotKey(
        this.mobileSessionTabsByWorktree,
        (id) => this.workspaceSessions.tryGetHostId(id),
        worktreeId
      )
  })

  /** A teammate's activate in their agent's Home picks the tab in their own workspace, answered as
   *  their Home (`toWireTabList`). */
  async activateMobileSessionTab(
    worktreeSelector: string,
    tabId: string,
    leafId: string | undefined,
    opts: MobileSessionTabActivationOptions
  ): Promise<RuntimeMobileSessionTabActivationResult> {
    const worktreeId =
      this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ??
      (await this.resolveWorkspaceSelector(worktreeSelector)).id
    const list = this.personTabListOf(opts.person, worktreeId)
    const selector = list === worktreeId ? worktreeSelector : `id:${list}`
    return toWireTabList(await this.activateListedTab(selector, tabId, leafId, opts)).frame
  }

  private async activateListedTab(
    worktreeSelector: string,
    tabId: string,
    leafId: string | undefined,
    opts: MobileSessionTabActivationOptions
  ): Promise<RuntimeMobileSessionTabActivationResult> {
    const navigation = opts.navigation ?? (opts.notifyClients === false ? 'caller' : 'all')
    const targetsHost = navigationTargetsHost(navigation)
    const explicitWorktreeId = this.getExplicitSessionWorktreeIdSelector(worktreeSelector)
    let worktreeId =
      explicitWorktreeId ?? (await this.resolveWorkspaceSelector(worktreeSelector)).id
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    await this.refreshMobileSessionPtyRecords(worktreeId)
    // Why: the renderer can publish the host's spelling while inventory refresh is pending.
    worktreeId = this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ?? worktreeId
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    tabId = resolveChatTabActivation(snapshot?.tabs ?? [], tabId)
    const directTab = snapshot?.tabs.find((candidate) => candidate.id === tabId)
    const tab = leafId
      ? ((directTab?.type === 'terminal' && directTab.leafId === leafId ? directTab : undefined) ??
        snapshot?.tabs.find(
          (candidate) =>
            candidate.type === 'terminal' &&
            candidate.parentTabId === tabId &&
            candidate.leafId === leafId
        ))
      : findAddressedSessionTab(snapshot?.tabs, tabId)
    if (!tab) {
      throw new Error('tab_not_found')
    }

    // The check reads the workspace the caller names: a teammate's own is their Home.
    const check = (sessionId?: string, actualWorktreeId = worktreeId) =>
      opts.beforeActivate?.({ sessionId, worktreeId: toWireWorkspaceId(actualWorktreeId) })
    check(tab.type === 'agent-session' ? tab.sessionId : undefined)
    if (tab.type === 'terminal') {
      // Serve-created/restored tabs may lack renderer adoption; materialize locally even when phone-only navigation suppresses desktop focus.
      const automatic = isAutomaticTabActivation(opts.intent)
      const pane = { worktreeId, tabId: tab.parentTabId, leafId: tab.leafId }
      if (!automatic) {
        // An open during a sleep waits it out, so main's record decides, not a terminal being stopped.
        await this.settleWorktreeTerminalSleep(worktreeId)
      }
      // Read after the wait: a terminal the sleep stopped meanwhile no longer reads ready.
      const publicTab = this.toMobileSessionTabsResult(snapshot!).tabs.find(
        (candidate) => candidate.type === 'terminal' && candidate.id === tab.id
      )
      const session = this.getWorkspaceSessionForWorktree(worktreeId)
      const needsStart =
        publicTab?.type === 'terminal' &&
        // A window may still list a slept pane's stopped terminal: main's own record decides.
        (publicTab.status !== 'ready' || sleptPaneAwaitsWake(session, pane, this.ptysById))
      const heldByRemoval =
        automatic && needsStart && this.isRemovingTabWorkspace(worktreeId, pane.tabId)
      const shouldMaterializePendingTerminal =
        needsStart &&
        !heldByRemoval &&
        // Explicit tab opens wake slept panes (#11598); refuse only automatic probes.
        (!automatic ||
          (!this.paneOwnedResume.isDeliberatelyParkedPane(worktreeId, tab) &&
            !this.isWorktreeTerminalSleepHeld(worktreeId))) &&
        // An early launch tab waits for its launch's own spawn; a failed launch's pane, for a Restart.
        !isAgentLaunchHoldingPane(worktreeId, { kind: 'pane', ...pane }) &&
        (!targetsHost ||
          !windowOwns(worktreeId) ||
          !this.notifier?.focusTerminal ||
          isHeadlessTerminalRow(snapshot!, tab))
      if (shouldMaterializePendingTerminal) {
        const targetGroupId = snapshot?.tabGroups?.find((group) =>
          group.tabOrder.includes(tab.parentTabId)
        )?.id
        // An explicit tab open is the user's act; an automatic probe never starts a stopped distro.
        const trigger = {
          automatic,
          targetsHost,
          targetGroupId,
          ...(automatic ? {} : { wslUserAct: true as const }),
          // Only a user's open carries the client's saved conversation (#9827).
          ...(!automatic && opts.resumeHint ? { resumeHint: opts.resumeHint } : {})
        }
        let startupCwdFallback: RuntimeMobileSessionTabActivationResult['startupCwdFallback']
        try {
          const started = await this.ensureRestoredPaneStarted(pane, trigger)
          // An exited window-tab start stays exited: the phone opens the tab, nothing runs again.
          if (started === null && !this.paneStarter().isSpent(pane)) {
            throw new Error('tab_not_found')
          }
          startupCwdFallback = started?.startupCwdFallback
        } catch (err) {
          if (automatic && isWorktreeTerminalsSleepingError(err)) {
            // The host may sleep this worktree while the probe waits for its spawn lock.
            return this.clientTabNavigation.apply(
              await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
                includeAgentSenders: opts.includeAgentSenders
              }),
              tab.id,
              navigation,
              opts.clientNavigationId
            )
          }
          throw err
        }
        if (!automatic) {
          recordShownTerminalUserOpen(this, worktreeId, tab.id)
        }
        const activated = this.clientTabNavigation.apply(
          await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
            includeAgentSenders: opts.includeAgentSenders
          }),
          tab.id,
          navigation,
          opts.clientNavigationId
        )
        return startupCwdFallback ? { ...activated, startupCwdFallback } : activated
      }
      const callerSnapshot = await this.getMobileSessionTabsForWorktree(
        worktreeId,
        opts.clientNavigationId,
        { includeAgentSenders: false }
      )
      const activeSibling =
        tab.id === tabId || leafId
          ? null
          : callerSnapshot.tabs.find(
              (
                candidate
              ): candidate is Extract<
                RuntimeMobileSessionTabsResult['tabs'][number],
                { type: 'terminal' }
              > =>
                candidate.type === 'terminal' &&
                candidate.parentTabId === tab.parentTabId &&
                candidate.isActive
            )
      const targetTab = activeSibling ?? tab
      if (!automatic) {
        recordShownTerminalUserOpen(this, worktreeId, targetTab.id)
      }
      const focusHost = targetsHost && !heldByRemoval
      if (focusHost && (!windowOwns(worktreeId) || !this.notifier?.focusTerminal)) {
        if (
          !targetTab.isActive &&
          this.headlessTerminalActivation.appliesTo(snapshot!, targetTab)
        ) {
          this.headlessTerminalActivation.activate(worktreeId, snapshot!, targetTab)
        }
      } else if (focusHost) {
        this.notifier?.focusTerminal?.(targetTab.parentTabId, worktreeId, targetTab.leafId)
      }
      return this.clientTabNavigation.apply(
        await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
          includeAgentSenders: opts.includeAgentSenders
        }),
        targetTab.id,
        navigation,
        opts.clientNavigationId
      )
    } else if (tab.type === 'browser') {
      if (tab.browserPageId) {
        await this.serveBrowserTabs.start(worktreeId, tab.browserPageId)
      }
      // Browser rows are renderer-owned; session-tab focus preserves desktop order/group authority.
      if (targetsHost && windowOwns(worktreeId)) {
        this.notifier?.focusEditorTab?.(tab.id, worktreeId)
      }
    } else if (targetsHost && windowOwns(worktreeId)) {
      this.notifier?.focusEditorTab?.(tab.id, worktreeId)
    }
    const current = await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
      includeAgentSenders: opts.includeAgentSenders
    })
    const selected = current.tabs.find((candidate) => candidate.id === tab.id)
    check(selected?.type === 'agent-session' ? selected.sessionId : undefined, current.worktree)
    return this.clientTabNavigation.apply(current, tab.id, navigation, opts.clientNavigationId)
  }

  /** Of the host's list: a teammate's own list reopens its tabs where they open. */
  reopenClosedMobileSessionTab(worktreeId: string, tabId: string): void {
    this.clientSessionTabSelections.reopenForAllClients(worktreeId, tabId)
  }
}
