import {
  assertMobileSessionTabActivationActive,
  buildPendingTerminalActivationTrigger,
  findActiveTerminalSibling,
  findMobileSessionActivationTab,
  pendingTerminalSessionId,
  requireMobileSessionTerminalTab,
  WORKTREE_SLEEP_SETTLE_TIMEOUT_MS,
  type MobileSessionTabActivationOptions
} from './mobile-session-tab-activation-options'
import type { RuntimeWorkspaceSelectors as WorkspaceSelectors } from '../../workspaces/workspace-selectors'
import type { OrcaRuntimeWithApplyMobileSessionTabNavigation as MobileSessionNavigation } from './apply-mobile-session-tab-navigation'
import type { OrcaRuntimeWithAgentSessionResumeOwnership as AgentSessionResume } from './agent-session-resume-ownership'
import type { OrcaRuntimeWithStopTerminalsForWorktree as WorktreeTerminalStop } from '../../terminal/stop/worktree-terminal-stop'
import { OrcaRuntimeWithRestoredPaneStart } from './restored-pane-materialize'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { isAgentLaunchRunningIn } from '../../../agent-launch/agent-launch-pane-attachment'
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
  protected abstract acquireWorktreeTerminalMutation(
    ...args: Parameters<WorktreeTerminalStop['acquireWorktreeTerminalMutation']>
  ): ReturnType<WorktreeTerminalStop['acquireWorktreeTerminalMutation']>
  protected abstract shouldMaterializeHeadlessMobileSessionTab(
    ...args: Parameters<MobileSessionNavigation['shouldMaterializeHeadlessMobileSessionTab']>
  ): ReturnType<MobileSessionNavigation['shouldMaterializeHeadlessMobileSessionTab']>
  protected abstract applyMobileSessionTabNavigation(
    ...args: Parameters<MobileSessionNavigation['applyMobileSessionTabNavigation']>
  ): ReturnType<MobileSessionNavigation['applyMobileSessionTabNavigation']>
  protected abstract shouldPersistHeadlessMobileSessionActivation(
    ...args: Parameters<MobileSessionNavigation['shouldPersistHeadlessMobileSessionActivation']>
  ): ReturnType<MobileSessionNavigation['shouldPersistHeadlessMobileSessionActivation']>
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
    leafId?: string,
    opts: MobileSessionTabActivationOptions = {}
  ): Promise<RuntimeMobileSessionTabActivationResult> {
    assertMobileSessionTabActivationActive(opts.signal)
    const navigation = opts.navigation ?? (opts.notifyClients === false ? 'caller' : 'all')
    const targetsHost = navigationTargetsHost(navigation)
    const explicitWorktreeId = this.getExplicitSessionWorktreeIdSelector(worktreeSelector)
    let worktreeId =
      explicitWorktreeId ?? (await this.resolveWorkspaceSelector(worktreeSelector)).id
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    await this.refreshMobileSessionPtyRecords(worktreeId)
    assertMobileSessionTabActivationActive(opts.signal)
    // Why: the renderer can publish the host's spelling while inventory refresh is pending.
    worktreeId = this.getExplicitSessionWorktreeIdSelector(worktreeSelector) ?? worktreeId
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    tabId = resolveChatTabActivation(snapshot?.tabs ?? [], tabId)
    const tab = findMobileSessionActivationTab(snapshot, tabId, leafId)
    if (!tab) {
      throw new Error('tab_not_found')
    }
    const readTerminalTab = () =>
      requireMobileSessionTerminalTab(
        this.mobileSessionTabsByWorktree.get(worktreeId),
        tabId,
        leafId,
        opts.signal
      )
    const finishNavigation = async (activeId: string) => {
      const refreshed = await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
        includeAgentSenders: opts.includeAgentSenders
      })
      assertMobileSessionTabActivationActive(opts.signal)
      return this.applyMobileSessionTabNavigation(
        refreshed,
        activeId,
        navigation,
        opts.clientNavigationId
      )
    }
    const check = (sessionId?: string, actualWorktreeId = worktreeId) =>
      opts.beforeActivate?.({ sessionId, worktreeId: actualWorktreeId })
    check(tab.type === 'agent-session' ? tab.sessionId : undefined)
    if (tab.type === 'terminal') {
      // Serve-created/restored tabs may lack renderer adoption; materialize locally even when phone-only navigation suppresses desktop focus.
      const automatic = isAutomaticTabActivation(opts.intent)
      const deadline = Date.now() + WORKTREE_SLEEP_SETTLE_TIMEOUT_MS
      if (!automatic) {
        // An open during a sleep waits it out, so main's record decides, not a terminal being stopped.
        await this.settleWorktreeTerminalSleep(worktreeId, { deadline, signal: opts.signal })
      }
      let { currentSnapshot, currentTab } = readTerminalTab()
      const pane = { worktreeId, tabId: currentTab.parentTabId, leafId: currentTab.leafId }
      // Read after the wait: a terminal the sleep stopped meanwhile no longer reads ready.
      const publicTab = this.toMobileSessionTabsResult(currentSnapshot).tabs.find(
        (candidate) => candidate.type === 'terminal' && candidate.id === currentTab.id
      )
      const session = this.getWorkspaceSessionForWorktree(worktreeId)
      const shouldMaterializePendingTerminal =
        publicTab?.type === 'terminal' &&
        // A window may still list a slept pane's stopped terminal: main's own record decides.
        (publicTab.status !== 'ready' || sleptPaneAwaitsWake(session, pane, this.ptysById)) &&
        // Explicit tab opens wake slept panes (#11598); refuse only automatic probes.
        (!automatic ||
          (!this.isDeliberatelyParkedPane(worktreeId, currentTab) &&
            !this.isWorktreeTerminalSleepHeld(worktreeId))) &&
        // An early launch tab must wait for its launch's own spawn.
        !isAgentLaunchRunningIn(worktreeId, { kind: 'pane', ...pane }) &&
        (!targetsHost ||
          !this.notifier?.focusTerminal ||
          this.shouldMaterializeHeadlessMobileSessionTab(currentSnapshot, currentTab))
      if (shouldMaterializePendingTerminal) {
        ;(await this.acquireWorktreeTerminalMutation(worktreeId, 'shared', deadline, opts.signal))()
        ;({ currentSnapshot, currentTab } = readTerminalTab())
        const trigger = buildPendingTerminalActivationTrigger(currentSnapshot, currentTab, {
          automatic,
          targetsHost
        })
        let startupCwdFallback: RuntimeMobileSessionTabActivationResult['startupCwdFallback']
        try {
          if (ORCA_LAYOUT_OWNER_IS_MAIN) {
            const started = await this.ensureRestoredPaneStarted(pane, trigger)
            // An exited window-tab start stays exited: the phone opens the tab, nothing runs again.
            if (started === null && !this.paneStarter().isSpent(pane)) {
              throw new Error('tab_not_found')
            }
            startupCwdFallback = started?.startupCwdFallback
          } else {
            const created = await this.materializePendingMobileSessionTerminal(
              worktreeId,
              currentTab,
              {
                ...trigger,
                ...(opts.signal ? { signal: opts.signal } : {}),
                sessionId: pendingTerminalSessionId(currentTab)
              }
            )
            startupCwdFallback = created.startupCwdFallback
          }
        } catch (err) {
          if (automatic && isWorktreeTerminalsSleepingError(err)) {
            assertMobileSessionTabActivationActive(opts.signal)
            // The host may sleep this worktree while the probe waits for its spawn lock.
            return await finishNavigation(currentTab.id)
          }
          throw err
        }
        assertMobileSessionTabActivationActive(opts.signal)
        if (!automatic) {
          recordShownTerminalUserOpen(this, worktreeId, currentTab.id)
        }
        const activated = await finishNavigation(currentTab.id)
        return startupCwdFallback ? { ...activated, startupCwdFallback } : activated
      }
      const callerSnapshot = await this.getMobileSessionTabsForWorktree(
        worktreeId,
        opts.clientNavigationId,
        { includeAgentSenders: false }
      )
      assertMobileSessionTabActivationActive(opts.signal)
      const targetTab =
        findActiveTerminalSibling(callerSnapshot, currentTab, tabId, leafId) ?? currentTab
      if (!automatic) {
        recordShownTerminalUserOpen(this, worktreeId, targetTab.id)
      }
      if (targetsHost && !this.notifier?.focusTerminal) {
        if (
          !targetTab.isActive &&
          this.shouldPersistHeadlessMobileSessionActivation(currentSnapshot, targetTab)
        ) {
          this.activateHeadlessMobileSessionTerminalTab(worktreeId, currentSnapshot, targetTab)
        }
      } else if (targetsHost) {
        this.notifier?.focusTerminal?.(targetTab.parentTabId, worktreeId, targetTab.leafId)
      }
      return await finishNavigation(targetTab.id)
    } else if (tab.type === 'browser') {
      if (tab.browserPageId) {
        await this.serveBrowserTabs.start(worktreeId, tab.browserPageId)
        assertMobileSessionTabActivationActive(opts.signal)
      }
      // Browser rows are renderer-owned; session-tab focus preserves desktop order/group authority.
      if (targetsHost) {
        this.notifier?.focusEditorTab?.(tab.id, worktreeId)
      }
    } else {
      if (targetsHost) {
        this.notifier?.focusEditorTab?.(tab.id, worktreeId)
      }
    }
    const current = await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
      includeAgentSenders: opts.includeAgentSenders
    })
    assertMobileSessionTabActivationActive(opts.signal)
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
