import {
  getTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '@/store/terminals/retirement/terminal-notice-lifetime'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { withoutSleepingSessionsOfTab } from './sleeping-session-tab-retirement'
import { sweepRetiredTerminalTabState } from './retired-terminal-tab-state-sweep'
import { getRecentlyClosedTabPosition } from '../../slices/tabs/recently-closed-tab-position'
import { resolveTerminalTabTitle } from '#shared/workspace-layout/tab-groups/tab-title-resolution'
import { readLiveTerminalTabTitle } from '../../keyed-subscriptions/live-tab-title-store'
import { pushClosedTerminalTabSnapshot } from '../tabs/recently-closed-terminal-tabs'
import { pushRecentlyClosedTabKind } from '../../slices/tabs/recently-closed-tabs'
// Use store-free registry to avoid reentering slice creation through terminal-parked-tab-watchers.
import { retireParkedTerminalTab } from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { buildTerminalTabRetirementPlan } from './terminal-tab-retirement'
import type { TerminalSlice } from '../terminal-state'
import { startTerminalTabProviderRetirement } from './terminal-tab-close-providers'
import { stopLegacyRelayBridgedShellsForTab } from './legacy-relay-bridged-tab-close'
import { commitTerminalSurfaceClose } from './terminal-surface-close-intent'
import { recordTerminalTabCloseThroughLayoutOwner } from './terminal-tab-close-layout-owner'
import { omitUnverifiedPtyLossTabIds } from '../pty/terminal-unverified-pty-loss'
import { removePaneKeysByTabPrefix } from '../../slices/agent-status/pane-authority/agent-status-pane-keyed-records'
import { removeTabsAttention } from '../../slices/workspace-attention/subject-attention-transitions'
import { omitRecordKeys } from '../../slices/worktrees/teardown/record-key-omission'
import { deleteNativeChatComposerDraftsForTab } from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import { dropNativeChatPendingAttachmentsForTab } from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { noteAgentLaunchPaneClosedByUser } from '@/lib/agent-session/launch/pane/agent-launch-pane-closes'
import { settleAgentLaunchPaneStart } from '@/lib/agent-session/launch/pane/agent-launch-pane-start'
import { settleAttentionRemovedBy } from '../../slices/workspace-attention/attention-removal-follow-up'
import { runAsAutomaticDeselection } from '../../workspaces/selection/active-worktree-deselection-intent'
import { retireClaimedSleepRecord } from '@/lib/agent-session/resume/sleep-record-retirement'
import { recordDraft, tabBucketDraft } from '../../record-transitions/keyed-record-transitions'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createTerminalTabCloseActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TerminalSlice, 'closeTab'> {
  return {
    closeTab: (tabId, opts) => {
      const closeReason = opts?.reason ?? 'user'
      // Why narrowed separately: main alone records a close for a process exit.
      const intentReason = closeReason === 'pty-exit' ? null : closeReason
      const retiresSession = intentReason !== null
      const retirementPlan =
        opts?.precomputedRetirementPlan?.tabId === tabId
          ? opts.precomputedRetirementPlan
          : buildTerminalTabRetirementPlan(get(), tabId)
      const closingPtyIds = new Set([
        ...retirementPlan.localOrSshPtyIds,
        ...retirementPlan.runtimeTerminals.map((terminal) => terminal.ptyId),
        ...retirementPlan.cleanupOnlyPtyIds,
        ...retirementPlan.unroutablePtyIds
      ])
      const retiringNotices = [...closingPtyIds].flatMap((id) => {
        const lifetime = getTerminalNoticeLifetime(id)
        return lifetime ? [lifetime] : []
      })
      let closingWorktreeId: string | null = null
      retireClaimedSleepRecord(closeReason, get().automaticAgentResumeClaimsByTabId?.[tabId])
      // Why: a parked tab has no mounted TerminalPane cleanup, so revoke its observer/candidate state before provider exit races.
      retireParkedTerminalTab(tabId)
      if (retiresSession) {
        startTerminalTabProviderRetirement({
          localPtyTeardownOwnedExternally: opts?.localPtyTeardownOwnedExternally === true,
          remoteCloseOwnedByHost: opts?.remoteCloseOwnedByHost === true,
          retirementPlan,
          state: get(),
          tabId
        })
        if (opts?.localPtyTeardownOwnedExternally !== true) {
          // Why regardless of a host-owned close: the managed server never ran a relay-era shell.
          void stopLegacyRelayBridgedShellsForTab(get(), tabId, retirementPlan)
        }
      }
      settleAttentionRemovedBy(set, get, () =>
        set((s) => {
          // Reuse one iterable for all per-tab omissions in this close.
          const closingTabIds = [tabId]
          const omitByTabId = <T>(record: Record<string, T>): Record<string, T> =>
            omitRecordKeys(record, closingTabIds)
          // Partial test slices may lack a record; omitRecordKeys normalizes those to {}.
          const omitAddressedByTabId = <T>(record: Record<string, T>): Record<string, T> => {
            if (!record) {
              return {}
            }
            const draft = recordDraft(record)
            draft.delete(tabId)
            return draft.finish()
          }
          const tabsDraft = tabBucketDraft(s.tabsByWorktree)
          let closedTab: TerminalTab | null = null
          let closedWorktreeId: string | null = null
          for (const [wId, before] of Object.entries(s.tabsByWorktree)) {
            const closing = before.find((t) => t.id === tabId)
            if (closing) {
              closingWorktreeId = wId
              // User close cancels pending agent launch; every close settles its startup wait to prevent delivery into a vanished tab.
              if (closing.agentLaunchPane && !closing.agentLaunchPane.outcome) {
                if (closeReason === 'user') {
                  noteAgentLaunchPaneClosedByUser(tabId, closing.agentLaunchPane.leafId)
                } else {
                  settleAgentLaunchPaneStart(tabId, closing.agentLaunchPane.leafId, null)
                }
              }
              // Why: capture the first-matched tab's snapshot for the Cmd+Shift+T reopen stack (see capturedSnapshot below).
              if (!closedTab) {
                closedTab = closing
                closedWorktreeId = wId
              }
            }
            const after = before.filter((t) => t.id !== tabId)
            if (after.length !== before.length) {
              tabsDraft.set(wId, after)
            }
          }
          const next = tabsDraft.finish()
          // Session-only tombstone fences synchronous SSH pulls before main acknowledges close; retire once merge moves to main.
          const nextClosedTombstones =
            intentReason && closedWorktreeId && opts?.remoteCloseOwnedByHost !== true
              ? {
                  ...s.closedTerminalTabTombstonesByTabId,
                  [tabId]: {
                    closedAt: Date.now(),
                    worktreeId: closedWorktreeId,
                    reason: intentReason
                  }
                }
              : s.closedTerminalTabTombstonesByTabId
          // Why: only explicit user closes feed the Cmd+Shift+T reopen stack; cleanup/PTY-exit closes must not pollute undo history.
          const closedPosition =
            closedWorktreeId && closedTab
              ? getRecentlyClosedTabPosition(s, closedWorktreeId, closedTab.id)
              : undefined
          const capturedSnapshot =
            closeReason === 'user' &&
            opts?.captureRecentlyClosed !== false &&
            closedTab &&
            closedWorktreeId
              ? {
                  tabId,
                  title: resolveTerminalTabTitle(
                    { ...closedTab, title: readLiveTerminalTabTitle(tabId, closedTab.title) },
                    s.settings?.tabAutoGenerateTitle === true,
                    closedTab.title
                  ),
                  closedAt: Date.now(),
                  ...(closedTab.startupCwd ? { startupCwd: closedTab.startupCwd } : {}),
                  ...(closedTab.shellOverride ? { shellOverride: closedTab.shellOverride } : {}),
                  ...(closedTab.customTitle ? { customTitle: closedTab.customTitle } : {}),
                  ...(closedTab.color ? { color: closedTab.color } : {}),
                  ...(closedPosition ? { position: closedPosition } : {})
                }
              : null
          const nextExpanded = omitByTabId(s.expandedPaneByTabId)
          const nextCanExpand = omitByTabId(s.canExpandPaneByTabId)
          const nextLayouts = omitAddressedByTabId(s.terminalLayoutsByTabId)
          const nextLocalOnlyScrollback = omitByTabId(s.localOnlyScrollbackByTabId)
          const nextPtyIdsByTabId = omitAddressedByTabId(s.ptyIdsByTabId)
          const nextLastKnownRelay = omitAddressedByTabId(s.lastKnownRelayPtyIdByTabId)
          const nextDeferredSshSessionIdsByTabId = omitByTabId(s.deferredSshSessionIdsByTabId)
          const nextPendingReconnectPtyIdByTabId = omitAddressedByTabId(
            s.pendingReconnectPtyIdByTabId
          )
          const nextRuntimePaneTitlesByTabId = omitAddressedByTabId(s.runtimePaneTitlesByTabId)
          const nextUnverifiedPtyLossTabIds = omitUnverifiedPtyLossTabIds(
            s.unverifiedPtyLossTabIds,
            [tabId]
          )
          // Why: unchanged marker records keep their reference, so unrelated closes don't force full-state selector re-eval.
          const attentionPatch = removeTabsAttention(s, closingTabIds)
          const nextLastTerminalInputAtByPaneKey = removePaneKeysByTabPrefix(
            s.lastTerminalInputAtByPaneKey,
            tabId
          )
          const nextSleepingAgentSessionsByPaneKey = retiresSession
            ? withoutSleepingSessionsOfTab(s.sleepingAgentSessionsByPaneKey, tabId)
            : s.sleepingAgentSessionsByPaneKey
          const nextPendingStartupByTabId = omitAddressedByTabId(s.pendingStartupByTabId)
          const nextAutomaticAgentResumeClaimsByTabId = omitByTabId(
            s.automaticAgentResumeClaimsByTabId
          )
          const nextNativeChatLaunchPromptByTabId = omitByTabId(s.nativeChatLaunchPromptByTabId)
          const nextNativeChatLaunchDraftByTabId = omitByTabId(s.nativeChatLaunchDraftByTabId)
          const nextPendingInitialCwdByTabId = omitByTabId(s.pendingInitialCwdByTabId)
          const nextPendingIssueCommandSplitByTabId = omitByTabId(s.pendingIssueCommandSplitByTabId)
          // Why: cache timer keys are `${tabId}:${leafId}` composites; remove all entries for the closing tab.
          const nextCacheTimer = removePaneKeysByTabPrefix(s.cacheTimerByKey, tabId)
          // Why: keep activeTabIdByWorktree in sync when closing a background-worktree tab, else the stale remembered tab falls back to tabs[0] on switch.
          let nextActiveTabIdByWorktree = s.activeTabIdByWorktree
          for (const [wId, tabs] of Object.entries(next)) {
            if (nextActiveTabIdByWorktree[wId] !== tabId) {
              continue
            }
            if (nextActiveTabIdByWorktree === s.activeTabIdByWorktree) {
              nextActiveTabIdByWorktree = { ...s.activeTabIdByWorktree }
            }
            nextActiveTabIdByWorktree[wId] = tabs[0]?.id ?? null
          }
          // Why: keep tabBarOrderByWorktree in sync so stale terminal IDs don't linger and shift positions on later tab operations.
          let nextTabBarOrderByWorktree: Record<string, string[]> = s.tabBarOrderByWorktree
          for (const wId of Object.keys(s.tabBarOrderByWorktree)) {
            const order = s.tabBarOrderByWorktree[wId]
            if (!order?.includes(tabId)) {
              continue
            }
            if (nextTabBarOrderByWorktree === s.tabBarOrderByWorktree) {
              nextTabBarOrderByWorktree = { ...s.tabBarOrderByWorktree }
            }
            nextTabBarOrderByWorktree[wId] = order.filter((entryId) => entryId !== tabId)
          }
          // Clear unconsumed snapshots/cold restores even if closed before pane mount to bound memory.
          let nextSnapshots = s.pendingSnapshotByPtyId
          let nextColdRestores = s.pendingColdRestoreByPtyId
          for (const closingId of closingPtyIds) {
            if (closingId in nextSnapshots) {
              nextSnapshots = { ...nextSnapshots }
              delete nextSnapshots[closingId]
            }
            if (closingId in nextColdRestores) {
              nextColdRestores = { ...nextColdRestores }
              delete nextColdRestores[closingId]
            }
          }
          return {
            tabsByWorktree: next,
            activeTabId: s.activeTabId === tabId ? null : s.activeTabId,
            activeTabIdByWorktree: nextActiveTabIdByWorktree,
            ptyIdsByTabId: nextPtyIdsByTabId,
            lastKnownRelayPtyIdByTabId: nextLastKnownRelay,
            deferredSshSessionIdsByTabId: nextDeferredSshSessionIdsByTabId,
            pendingReconnectPtyIdByTabId: nextPendingReconnectPtyIdByTabId,
            runtimePaneTitlesByTabId: nextRuntimePaneTitlesByTabId,
            runtimePaneTitleAuthoritativeRevisionByTabId: omitByTabId(
              s.runtimePaneTitleAuthoritativeRevisionByTabId
            ),
            ...(nextUnverifiedPtyLossTabIds !== s.unverifiedPtyLossTabIds
              ? { unverifiedPtyLossTabIds: nextUnverifiedPtyLossTabIds }
              : {}),
            ...(nextSleepingAgentSessionsByPaneKey !== s.sleepingAgentSessionsByPaneKey
              ? { sleepingAgentSessionsByPaneKey: nextSleepingAgentSessionsByPaneKey }
              : {}),
            ...(nextClosedTombstones !== s.closedTerminalTabTombstonesByTabId
              ? { closedTerminalTabTombstonesByTabId: nextClosedTombstones }
              : {}),
            ...attentionPatch,
            lastTerminalInputAtByPaneKey: nextLastTerminalInputAtByPaneKey,
            expandedPaneByTabId: nextExpanded,
            canExpandPaneByTabId: nextCanExpand,
            terminalLayoutsByTabId: nextLayouts,
            localOnlyScrollbackByTabId: nextLocalOnlyScrollback,
            pendingStartupByTabId: nextPendingStartupByTabId,
            automaticAgentResumeClaimsByTabId: nextAutomaticAgentResumeClaimsByTabId,
            nativeChatLaunchPromptByTabId: nextNativeChatLaunchPromptByTabId,
            nativeChatLaunchDraftByTabId: nextNativeChatLaunchDraftByTabId,
            pendingInitialCwdByTabId: nextPendingInitialCwdByTabId,
            pendingIssueCommandSplitByTabId: nextPendingIssueCommandSplitByTabId,
            cacheTimerByKey: nextCacheTimer,
            tabBarOrderByWorktree: nextTabBarOrderByWorktree,
            pendingSnapshotByPtyId: nextSnapshots,
            pendingColdRestoreByPtyId: nextColdRestores,
            codexRestartNoticeByPtyId: omitRecordKeys(s.codexRestartNoticeByPtyId, closingPtyIds),
            pendingPaneAccountRestarts: omitRecordKeys(s.pendingPaneAccountRestarts, closingPtyIds),
            ...(capturedSnapshot && closedWorktreeId
              ? {
                  recentlyClosedTerminalTabsByWorktree: pushClosedTerminalTabSnapshot(
                    s.recentlyClosedTerminalTabsByWorktree,
                    closedWorktreeId,
                    capturedSnapshot
                  ),
                  recentlyClosedTabKindsByWorktree: pushRecentlyClosedTabKind(
                    s.recentlyClosedTabKindsByWorktree,
                    closedWorktreeId,
                    'terminal'
                  )
                }
              : {})
          }
        })
      )
      if (retiresSession) {
        for (const lifetime of retiringNotices) {
          retireTerminalNoticeLifetime(lifetime)
        }
      }
      // Main records the close through layout.apply.
      if (
        intentReason &&
        closingWorktreeId &&
        opts?.remoteCloseOwnedByHost !== true &&
        !recordTerminalTabCloseThroughLayoutOwner(get(), closingWorktreeId, tabId, intentReason)
      ) {
        commitTerminalSurfaceClose(closingWorktreeId, { kind: 'tab', tabId }, intentReason)
      }
      // Why only a user close: it is the explicit abandon. Other closes keep the drafts until their
      // workspace is removed in Orca; drafts have no budget that retires them.
      if (closeReason === 'user') {
        deleteNativeChatComposerDraftsForTab(tabId)
        dropNativeChatPendingAttachmentsForTab(tabId)
      }
      // Share snapshot/removal sweeps so one path cannot silently miss newly added cleanup.
      sweepRetiredTerminalTabState(get(), tabId, closingWorktreeId)
      for (const tabs of Object.values(get().unifiedTabsByWorktree)) {
        const workspaceItem = tabs.find(
          (entry) => entry.contentType === 'terminal' && entry.entityId === tabId
        )
        if (workspaceItem) {
          const closeUnifiedTab = (): void => {
            get().closeUnifiedTab(workspaceItem.id, {
              recordInteraction: opts?.recordInteraction,
              ...(opts?.preserveWorktreeSelection ? { preserveWorktreeSelection: true } : {}),
              terminalRetirementHandled: true
            })
          }
          if (closeReason === 'pty-exit') {
            runAsAutomaticDeselection(closeUnifiedTab)
          } else {
            closeUnifiedTab()
          }
        }
      }
    }
  }
}
