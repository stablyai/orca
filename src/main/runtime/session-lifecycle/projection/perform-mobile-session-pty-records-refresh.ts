import { toWireWorkspaceId, windowOwns } from '../../session-tabs/person/person-workspace-target'
import type { MobileSessionTabActivationOptions } from './mobile-session-tab-activation-options'
import { findAddressedSessionTab } from '../../session-tabs/layout/addressed-session-tab'
import type { RuntimeWorkspaceSelectors as WorkspaceSelectors } from '../../workspaces/workspace-selectors'
import type { OrcaRuntimeWithApplyMobileSessionTabNavigation as MobileSessionNavigation } from './apply-mobile-session-tab-navigation'
import type { OrcaRuntimeWithAgentSessionResumeOwnership as AgentSessionResume } from './agent-session-resume-ownership'
import type { OrcaRuntimeWithStopTerminalsForWorktree as WorktreeTerminalStop } from '../../terminal/stop/worktree-terminal-stop'
import { OrcaRuntimeWithRestoredPaneStart } from './restored-pane-materialize'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { isAgentLaunchHoldingPane } from '../../../agent-launch/agent-launch-pane-attachment'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeMobileSessionTabActivationResult
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { includeTargetResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { navigationTargetsHost } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import { takeHostPickTicket } from '../../session-tabs/publication/host-tab-pick-order'
import { isAutomaticTabActivation } from '../../../../shared/workspace-layout/tab-groups/tab-activation-intent'
import { isWorktreeTerminalsSleepingError } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { sleptPaneAwaitsWake } from './slept-workspace-wake'

import { paneHoldsSession } from '../../terminal/surface/main-terminal-surfaces'
import { recordShownTerminalUserOpen } from '../../terminal/lifecycle/run-terminal-client-use'
import { resolveChatTabActivation } from '../../session-tabs/chat/agent-session-tab-identity'
export abstract class OrcaRuntimeWithPerformMobileSessionPtyRecordsRefresh extends OrcaRuntimeWithRestoredPaneStart {
  protected abstract toMobileSessionTabsResult(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsResult

  protected abstract buildResolvedWorktreeFromId(
    ...args: Parameters<WorkspaceSelectors['buildResolvedWorktreeFromId']>
  ): ReturnType<WorkspaceSelectors['buildResolvedWorktreeFromId']>
  protected abstract isDeliberatelyParkedPane(
    ...args: Parameters<AgentSessionResume['isDeliberatelyParkedPane']>
  ): ReturnType<AgentSessionResume['isDeliberatelyParkedPane']>
  protected abstract isWorktreeTerminalSleepHeld(
    ...args: Parameters<WorktreeTerminalStop['isWorktreeTerminalSleepHeld']>
  ): ReturnType<WorktreeTerminalStop['isWorktreeTerminalSleepHeld']>
  protected abstract settleWorktreeTerminalSleep(
    ...args: Parameters<WorktreeTerminalStop['settleWorktreeTerminalSleep']>
  ): ReturnType<WorktreeTerminalStop['settleWorktreeTerminalSleep']>
  protected abstract shouldMaterializeHeadlessMobileSessionTab(
    ...args: Parameters<MobileSessionNavigation['shouldMaterializeHeadlessMobileSessionTab']>
  ): ReturnType<MobileSessionNavigation['shouldMaterializeHeadlessMobileSessionTab']>
  protected abstract applyMobileSessionTabNavigation(
    ...args: Parameters<MobileSessionNavigation['applyMobileSessionTabNavigation']>
  ): ReturnType<MobileSessionNavigation['applyMobileSessionTabNavigation']>
  protected abstract shouldPersistHeadlessMobileSessionActivation(
    ...args: Parameters<MobileSessionNavigation['shouldPersistHeadlessMobileSessionActivation']>
  ): ReturnType<MobileSessionNavigation['shouldPersistHeadlessMobileSessionActivation']>
  protected abstract saveHeadlessHostPick(worktreeId: string, tabId: string, ticket: number): void
  protected abstract activateHeadlessMobileSessionTerminalTab(
    ...args: Parameters<MobileSessionNavigation['activateHeadlessMobileSessionTerminalTab']>
  ): ReturnType<MobileSessionNavigation['activateHeadlessMobileSessionTerminalTab']>

  protected async performMobileSessionPtyRecordsRefresh(
    targetWorktreeId: string | null
  ): Promise<PtyControllerInventory | null> {
    if (!this.ptyController?.listProcesses && !this.ptyController?.hasPty) {
      return null
    }
    // Floating PTYs need no Git/SSH workspace resolution.
    const isFloatingWorkspace = targetWorktreeId === FLOATING_TERMINAL_WORKTREE_ID
    const resolvedWorktrees = isFloatingWorkspace
      ? []
      : targetWorktreeId
        ? this.listResolvedWorktreesForExplicitTarget(targetWorktreeId)
        : await this.listResolvedWorktrees()
    // Query only the target's execution host; aggregate inventory can block behind unrelated SSH hosts.
    const targetExecutionHost = targetWorktreeId
      ? (resolvedWorktrees.find((worktree) => worktree.id === targetWorktreeId)?.hostId ??
        this.tryGetWorkspaceSessionHostIdForWorktree(targetWorktreeId))
      : null
    const parsedTargetHost = targetExecutionHost ? parseExecutionHostId(targetExecutionHost) : null
    // Paired runtime workspaces have another controller; never substitute this machine's PTY provider.
    if (parsedTargetHost?.kind === 'runtime') {
      return null
    }
    const targetConnectionId =
      parsedTargetHost?.kind === 'ssh'
        ? parsedTargetHost.targetId
        : targetWorktreeId
          ? null
          : undefined
    if (
      targetConnectionId !== null &&
      this.ptyController.supportsForegroundProcessEvidence &&
      !(await this.ptyController.supportsForegroundProcessEvidence(
        parsedTargetHost?.kind === 'ssh' ? parsedTargetHost.id : undefined
      ))
    ) {
      // Legacy relays ignore projection hints and would rescan the expensive process table on every mobile tick.
      return null
    }
    return await this.refreshPtyWorktreeRecordsWithControllerInventory(
      resolvedWorktrees,
      targetWorktreeId,
      undefined,
      targetConnectionId,
      false,
      { includeForegroundProcessEvidence: false }
    )
  }

  /** Targeted mobile opens must not wait for an unrelated SSH/Git worktree scan. */
  protected listResolvedWorktreesForExplicitTarget(targetWorktreeId: string): ResolvedWorktree[] {
    const snapshot = this.resolvedWorktrees.peek()
    const cached = snapshot && snapshot.expiresAt > Date.now() ? snapshot.worktrees : null
    const targetWorktree =
      cached?.find((worktree) => worktree.id === targetWorktreeId) ??
      (() => {
        const scope = parseWorkspaceKey(targetWorktreeId)
        if (scope?.type === 'folder') {
          const folder = this.store
            ?.getFolderWorkspaces?.()
            .find((workspace) => workspace.id === scope.folderWorkspaceId)
          return folder ? this.folderWorkspaceToResolvedWorktree(folder) : null
        }
        return this.buildResolvedWorktreeFromId(targetWorktreeId)
      })()
    if (!targetWorktree) {
      return []
    }
    return cached
      ? includeTargetResolvedWorktree(cached, targetWorktree)
      : this.listKnownResolvedWorktreesForExplicitTarget(targetWorktreeId, targetWorktree)
  }

  async activateMobileSessionTab(
    worktreeSelector: string,
    tabId: string,
    leafId: string | undefined,
    opts: MobileSessionTabActivationOptions
  ): Promise<RuntimeMobileSessionTabActivationResult> {
    const navigation = opts.navigation ?? (opts.notifyClients === false ? 'caller' : 'all')
    const targetsHost = navigationTargetsHost(navigation)
    const ticket = opts.hostPickTicket ?? takeHostPickTicket()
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
    if (targetsHost) {
      this.mobileSessionTabsByWorktree.hostPicks.record(worktreeId, ticket)
    }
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
          (!this.isDeliberatelyParkedPane(worktreeId, tab) &&
            !this.isWorktreeTerminalSleepHeld(worktreeId))) &&
        // An early launch tab waits for its launch's own spawn; a failed launch's pane, for a Restart.
        !isAgentLaunchHoldingPane(worktreeId, { kind: 'pane', ...pane }) &&
        (!targetsHost ||
          !windowOwns(worktreeId) ||
          !this.notifier?.focusTerminal ||
          this.shouldMaterializeHeadlessMobileSessionTab(snapshot!, tab))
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
            return this.applyMobileSessionTabNavigation(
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
        const activated = this.applyMobileSessionTabNavigation(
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
          this.shouldPersistHeadlessMobileSessionActivation(snapshot!, targetTab)
        ) {
          this.activateHeadlessMobileSessionTerminalTab(worktreeId, snapshot!, targetTab, ticket)
        }
      } else if (focusHost) {
        this.notifier?.focusTerminal?.(targetTab.parentTabId, worktreeId, targetTab.leafId)
      }
      return this.applyMobileSessionTabNavigation(
        await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
          includeAgentSenders: opts.includeAgentSenders
        }),
        targetTab.id,
        navigation,
        opts.clientNavigationId
      )
    }
    // A start that fails saves no pick.
    if (tab.type === 'browser' && tab.browserPageId) {
      await this.serveBrowserTabs.start(worktreeId, tab.browserPageId)
    }
    // A window owns desktop order/group authority; without one the host records the pick itself.
    if (targetsHost && (!windowOwns(worktreeId) || !this.notifier?.focusEditorTab)) {
      this.saveHeadlessHostPick(worktreeId, tab.id, ticket)
    } else if (targetsHost) {
      this.notifier?.focusEditorTab?.(tab.id, worktreeId)
    }
    const current = await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
      includeAgentSenders: opts.includeAgentSenders
    })
    const selected = current.tabs.find((candidate) => candidate.id === tab.id)
    check(selected?.type === 'agent-session' ? selected.sessionId : undefined, current.worktree)
    return this.applyMobileSessionTabNavigation(
      current,
      tab.id,
      navigation,
      opts.clientNavigationId
    )
  }

  /** Whether a pane may still hold an agent session: a terminal of it not proven exited, or none. */
  protected paneHoldsSession(paneKey: string): boolean {
    const panePtyIds = [...this.ptysById.values()].flatMap((pty) =>
      this.paneOfPty(pty).paneKey === paneKey ? [pty.ptyId] : []
    )
    return paneHoldsSession(this, paneKey, panePtyIds, (ptyId) => this.isPtyKnownExited(ptyId))
  }
}
