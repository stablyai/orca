import type { MobileSessionTabApplicationScope } from './mobile-session-tab-application-scope'
import {
  followTerminalRows,
  withReplacedTerminalHandles
} from '../../terminal/session/pane-layout/mobile-terminal-pane-layout'
import { dropClosedDocuments } from '../../files/session-documents/mobile-session-document-read-settlement'
import { useOrphanedMarkdownDrafts } from '../../files/session-documents/use-orphaned-markdown-drafts'
import {
  isRecoveringChatReturn,
  pendingSelectionHandle,
  pendingSelectionTabId,
  withoutPendingHandle,
  withoutPendingTabId
} from './pending-session-selection'
import { hostListedTabs, keepUnlistedCreatedTab, unlistedCreatedTab } from './unlisted-created-tab'
import { useMobilePreviewChatTab } from './use-mobile-preview-chat-tab'
import { leavingTabScope, waitsForLeavingTab } from './leaving-tab-hold'
import { settlePendingSelection } from './pending-session-tab-application'
import { useCallback, useLayoutEffect, useRef } from 'react'
import {
  getTerminalRecordsFromSessionTabs,
  mergeTerminalRecordsByCurrentOrder,
  mobileFileTabsReadSameDocument,
  mobileSessionTabsEqual,
  terminalRecordsEqual
} from '../../terminal/session/inventory/mobile-terminal-records'
import {
  applyClosedTabTombstones,
  confirmsMirroredTabSelection,
  keepChatsHostCannotRead,
  useSessionSnapshotGate
} from './session-tab-snapshot-gate'
import type { SessionTabsApplyOutcome } from './mobile-session-tabs-stream-health'
import { getActiveTabIdForHandle } from './terminal-tab-selection'
import { rememberClosingTerminalHandles } from './closing-terminal-tab-handles'
import { resolveActiveSessionTab } from './active-session-tab'
import { storedTabIsGone } from './notification-pane-tab'
import { withSessionTabStatusReceipts } from './mobile-session-tab-status-clock'
import { withRememberedNativeChatIdentity } from '../native-chat/conversation/mobile-native-chat-eligibility'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import { recordMobileNativeChatTabSessions } from '../native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import { pruneMobileNativeChatTabDrafts } from '../native-chat/composer/drafts/mobile-native-chat-draft-store'
import {
  trackPhoneOwnedDraftTabs,
  type DraftTabOwnership
} from '../native-chat/composer/drafts/mobile-native-chat-draft-tab-ownership'
import { useMobileSessionSenderSync } from './use-mobile-session-sender-sync'
import { useAuthoritativeBrowserSnapshot } from './authoritative-browser-snapshot-store'
import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import {
  applyActiveTabTerminalSelection,
  clearPendingTerminalSelection,
  dropExitedTerminalPick,
  releaseUnlistedActiveTerminal
} from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'

export function useMobileSessionTabApplication(scope: MobileSessionTabApplicationScope) {
  const { hostId, worktreeId } = scope.route
  const { setTerminals, terminalsRef } = scope.terminalState
  const {
    setSessionTabs,
    sessionTabsRef,
    setActiveSessionTabId,
    activeSessionTabIdRef,
    selectedSessionTabIdRef
  } = scope.tabState
  const { activeHandleRef, activeSessionTabTypeRef, pendingSelectionRef } = scope.selection
  const { unsubscribeTerminal } = scope.subscriptions
  const { setSplitTerminalHandles } = scope.panes
  const { mergeOrphanedMarkdownTabs, ...orphanedMarkdownDrafts } = useOrphanedMarkdownDrafts(scope)
  const { applySenderResult, ...senderSync } = useMobileSessionSenderSync(hostId, worktreeId)
  const { record, ...browserAuthority } = useAuthoritativeBrowserSnapshot(hostId, worktreeId)
  const draftOwnershipRef = useRef<DraftTabOwnership | null>(null)
  const acceptSessionSnapshot = useSessionSnapshotGate()
  // Stabilize scope ref so clientId/client hydration does not recreate applySessionTabs or double-subscribe session.tabs.
  const scopeRef = useRef(scope)
  useLayoutEffect(() => {
    scopeRef.current = scope
  })
  const { applyPreviewChatTab, ...previewChatTab } = useMobilePreviewChatTab(
    hostId,
    worktreeId,
    scopeRef
  )
  const applyRef = useRef<
    ((result: SessionTabsResult, source?: 'list' | 'stream', listFence?: number) => unknown) | null
  >(null)
  const applySessionTabs = useCallback(
    (
      result: SessionTabsResult,
      source?: 'list' | 'stream',
      listFence?: number,
      replay: (streamed: boolean) => void = () => void applyRef.current?.(result, source, listFence)
    ): SessionTabsApplyOutcome<MobileSessionTab> => {
      const s = scopeRef.current
      const leaving = leavingTabScope(hostId, worktreeId)
      if (waitsForLeavingTab(leaving, result, source === 'stream', replay)) {
        return { accepted: false }
      }
      const awaitedFirstSnapshot = s.tabState.appliedSnapshotMarkerRef.current.version === -1
      const recovering = isRecoveringChatReturn(pendingSelectionRef.current, result)
      if (!acceptSessionSnapshot(result, s.tabState.appliedSnapshotMarkerRef.current, recovering)) {
        applySenderResult(result, source === 'list' ? 'superseded-list' : source, listFence)
        return { accepted: false }
      }
      applySenderResult(result, source, listFence)
      const followsHost = result.navigationIntent === 'follow'
      const kept = keepUnlistedCreatedTab(
        followsHost ? null : pendingSelectionRef.current,
        keepChatsHostCannotRead(result, sessionTabsRef.current)
      )
      const keptTab = unlistedCreatedTab(kept.selection)
      if (!followsHost) {
        if (unlistedCreatedTab(pendingSelectionRef.current) && !keptTab) {
          selectedSessionTabIdRef.current = null
        }
        pendingSelectionRef.current = kept.selection
      }
      const applicationRevision = ++s.tabState.appliedSessionTabsRevisionRef.current
      const now = Date.now()
      let nextTabs = withRememberedNativeChatIdentity(
        withSessionTabStatusReceipts(
          applyClosedTabTombstones(kept.tabs, s.tabState.closedTabTombstonesRef.current, now),
          sessionTabsRef.current,
          now
        ),
        sessionTabsRef.current
      )
      const currentSessionTabs = sessionTabsRef.current
      // Every snapshot replaces these tabs, one that prunes nothing included.
      // One list at a time: a closed tab and the one that replaced it were never open together.
      recordMobileNativeChatTabSessions(hostId, worktreeId, currentSessionTabs)
      recordMobileNativeChatTabSessions(hostId, worktreeId, result.tabs)
      const orphanedDraftTabs = mergeOrphanedMarkdownTabs(nextTabs, currentSessionTabs)
      if (orphanedDraftTabs.length > 0) {
        nextTabs = [
          ...(followsHost
            ? orphanedDraftTabs.map((tab) => ({ ...tab, isActive: false }))
            : orphanedDraftTabs),
          ...nextTabs
        ]
      }
      nextTabs = applyPreviewChatTab(nextTabs, followsHost, result.tabs)
      const phoneOwnedTabIds = trackPhoneOwnedDraftTabs(
        draftOwnershipRef,
        `${hostId}\0${worktreeId}`,
        result.tabs,
        currentSessionTabs
      )
      const fromHost = confirmsMirroredTabSelection(result.publicationEpoch)
      const selectionClaims = [
        activeSessionTabIdRef.current,
        pendingSelectionTabId(pendingSelectionRef.current)
      ].filter((id): id is string => id !== null)
      if (
        result.tabs.length > 0 &&
        fromHost &&
        !result.clientHostedPagesUnreconciled &&
        !result.agentSessionsUnverifiable
      ) {
        pruneMobileNativeChatTabDrafts(hostId, worktreeId, result.tabs, [
          ...nextTabs.map((tab) => tab.id),
          ...phoneOwnedTabIds,
          ...selectionClaims
        ])
      }
      const nextTabsById = new Map(nextTabs.map((tab) => [tab.id, tab]))
      const changedFileTabIds: string[] = []
      for (const previous of currentSessionTabs) {
        const tab = nextTabsById.get(previous.id)
        if (
          tab?.type === 'file' &&
          previous.type === 'file' &&
          !mobileFileTabsReadSameDocument(previous, tab)
        ) {
          changedFileTabIds.push(tab.id)
        }
      }
      if (changedFileTabIds.length > 0) {
        s.documents.setFileDocs((prev) => {
          const next = new Map(prev)
          for (const id of changedFileTabIds) {
            next.delete(id)
          }
          return next
        })
      }
      if (fromHost && hostSnapshotAffirmsWorktreeContents(result)) {
        s.documents.setFileDocs((prev) => dropClosedDocuments(prev, nextTabsById, 'file'))
        s.documents.setMarkdownDocs((prev) => dropClosedDocuments(prev, nextTabsById, 'markdown'))
      }
      sessionTabsRef.current = nextTabs
      s.selection.initialSessionAutoCreateRef.current.sawSessionTabs ||= nextTabs.length > 0
      if (nextTabs.length === 0 && hostSnapshotAffirmsWorktreeContents(result)) {
        dropExitedTerminalPick(s, s.terminalState.terminalRowHandlesRef.current)
      }
      const terminalRows = followTerminalRows(
        s.terminalState.terminalRowHandlesRef.current,
        hostListedTabs(nextTabs, kept.selection)
      )
      s.terminalState.terminalRowHandlesRef.current = terminalRows.handles
      rememberClosingTerminalHandles(
        s.terminalState.closingTerminalTabsRef.current,
        terminalRows.handles
      )
      if (terminalRows.replaced.size > 0) {
        setSplitTerminalHandles((pair) => withReplacedTerminalHandles(pair, terminalRows.replaced))
      }
      // Avoid identical snapshot state updates that would tear down and replay subscriptions.
      setSessionTabs((prev) => (mobileSessionTabsEqual(prev, nextTabs) ? prev : nextTabs))
      record(result, applicationRevision)
      const terminalTabs = getTerminalRecordsFromSessionTabs(nextTabs)
      const mergedTerminalsForActive = mergeTerminalRecordsByCurrentOrder(
        terminalTabs,
        terminalsRef.current
      )
      terminalsRef.current = mergedTerminalsForActive
      setTerminals((prev) =>
        terminalRecordsEqual(prev, mergedTerminalsForActive) ? prev : mergedTerminalsForActive
      )
      s.terminalList.lastKnownTerminalCountRef.current = Math.max(
        s.terminalList.lastKnownTerminalCountRef.current,
        terminalTabs.length
      )
      s.terminalState.setTerminalsLoaded(true)
      const outcome = { accepted: true as const, effectiveTabs: nextTabs, applicationRevision }

      if (
        awaitedFirstSnapshot &&
        storedTabIsGone(selectedSessionTabIdRef.current, currentSessionTabs, nextTabs)
      ) {
        selectedSessionTabIdRef.current = null
      }
      const pending = pendingSelectionRef.current
      if (followsHost) {
        s.tabState.tabSwitchSeqRef.current += 1
        clearPendingTerminalSelection(s, true)
        pendingSelectionRef.current = null
        s.selection.pendingBrowserFocusPageIdRef.current = null
      } else {
        settlePendingSelection(s, result, nextTabs, source)
      }
      const pendingActiveSessionTabId = pendingSelectionTabId(pendingSelectionRef.current)
      const pendingActiveTerminalHandle = pendingSelectionHandle(pendingSelectionRef.current)
      const resolved = resolveActiveSessionTab(nextTabs, {
        pendingActiveSessionTabId,
        selectedSessionTabId: selectedSessionTabIdRef.current,
        navigationIntent: result.navigationIntent
      })
      let active = resolved.activeTab
      let selectionSource: string = resolved.selectionSource
      if (resolved.clearPendingActiveSessionTabId && !recovering) {
        const localAck =
          nextTabs.find((tab) => tab.isActive)?.id === pendingActiveSessionTabId && !fromHost
        selectionSource = localAck ? 'pending-tab-local-ack' : selectionSource
        if (!localAck) {
          pendingSelectionRef.current = withoutPendingTabId(pendingSelectionRef.current)
        }
      }
      if (pendingActiveTerminalHandle) {
        const pendingTerminalTab = nextTabs.find(
          (tab): tab is Extract<MobileSessionTab, { type: 'terminal' }> =>
            tab.type === 'terminal' && tab.terminal === pendingActiveTerminalHandle
        )
        const pendingTerminalExists = mergedTerminalsForActive.some(
          (terminal) => terminal.handle === pendingActiveTerminalHandle
        )
        if (active?.type === 'terminal' && active.terminal === pendingActiveTerminalHandle) {
          const snapshotActive = nextTabs.find((tab) => tab.isActive) ?? nextTabs[0] ?? null
          if (
            snapshotActive?.type === 'terminal' &&
            snapshotActive.terminal === pendingActiveTerminalHandle &&
            !fromHost
          ) {
            selectionSource = 'pending-handle-local-ack'
          } else {
            pendingSelectionRef.current = withoutPendingHandle(pendingSelectionRef.current)
          }
        } else if (pendingTerminalTab) {
          // Use handle fallback because host active flags lag taps and startup PTY tabs may lack stable ids.
          active = pendingTerminalTab
          selectionSource = 'pending-handle-tab'
        } else if (pendingTerminalExists) {
          const nextActiveTabId = getActiveTabIdForHandle(nextTabs, pendingActiveTerminalHandle)
          activeSessionTabIdRef.current = nextActiveTabId
          setActiveSessionTabId(nextActiveTabId)
          activeSessionTabTypeRef.current = 'terminal'
          // Update the active-handle ref with state so chat coverage/rearm cannot read the wrong WebView gate.
          activeHandleRef.current = pendingActiveTerminalHandle
          s.tabState.setActiveHandle(pendingActiveTerminalHandle)
          s.terminalSubscriber.subscribeToTerminal(pendingActiveTerminalHandle)
          return outcome
        } else {
          clearPendingTerminalSelection(s)
        }
      }
      if (keptTab) {
        // The strip shows this tab, but no host snapshot has confirmed it.
        pendingSelectionRef.current = kept.selection
      }
      s.streams.terminalDiagnosticsRef.current.tabsApplied(
        result,
        nextTabs,
        active,
        selectionSource
      )
      if (!resolved.retainSelectedSessionTabId || active !== resolved.activeTab) {
        selectedSessionTabIdRef.current = active?.id ?? null
      }
      activeSessionTabTypeRef.current = active?.type ?? null
      activeSessionTabIdRef.current = active?.id ?? null
      setActiveSessionTabId(active?.id ?? null)
      if (active) {
        applyActiveTabTerminalSelection(
          scopeRef.current,
          active,
          followsHost,
          pendingActiveSessionTabId,
          unsubscribeTerminal
        )
      } else if (awaitedFirstSnapshot || hostSnapshotAffirmsWorktreeContents(result)) {
        // Before the first snapshot only the phone's own copy could have picked one.
        releaseUnlistedActiveTerminal(scopeRef.current, pending, unsubscribeTerminal)
      }
      return outcome
    },
    [
      hostId,
      applyPreviewChatTab,
      applySenderResult,
      mergeOrphanedMarkdownTabs,
      record,
      worktreeId,
      unsubscribeTerminal,
      setSplitTerminalHandles
    ]
  )
  useLayoutEffect(() => {
    applyRef.current = applySessionTabs
  }, [applySessionTabs])
  return {
    applySessionTabs,
    ...previewChatTab,
    ...orphanedMarkdownDrafts,
    ...browserAuthority,
    ...senderSync
  }
}
