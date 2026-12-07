import * as paneLayout from '../../terminal/session/pane-layout/mobile-terminal-pane-layout'
import { orphanedMarkdownDraftTabs } from '../../files/session-documents/orphaned-markdown-draft-tabs'
import {
  pendingSelectionHandle,
  pendingSelectionTabId,
  resolveLaunchedSelection,
  withoutPendingHandle,
  withoutPendingTabId
} from './pending-session-selection'
import { useCallback, useRef } from 'react'
import * as terminalRecords from '../../terminal/session/inventory/mobile-terminal-records'
import * as snapshotGate from './session-tab-snapshot-gate'
import type { SessionTabsApplyOutcome } from './mobile-session-tabs-stream-health'
import { getActiveTabIdForHandle } from './terminal-tab-selection'
import { rememberClosingTerminalHandles } from './closing-terminal-tab-handles'
import { resolveActiveSessionTab } from './active-session-tab'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import { releaseTerminalCreateLock } from '../../terminal/session/creation/terminal-create-lock'
import { withSessionTabStatusReceipts } from './mobile-session-tab-status-clock'
import { withRememberedNativeChatIdentity } from '../native-chat/conversation/mobile-native-chat-eligibility'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import type { MobileSessionTerminalListModel } from '../../terminal/session/inventory/use-mobile-session-terminal-list'
import { pruneMobileNativeChatTabDrafts } from '../native-chat/composer/drafts/mobile-native-chat-draft-store'
import {
  trackPhoneOwnedDraftTabs,
  type DraftTabOwnership
} from '../native-chat/composer/drafts/mobile-native-chat-draft-tab-ownership'
import { useMobileSessionSenderSync } from './use-mobile-session-sender-sync'
import { useAuthoritativeBrowserSnapshot } from './authoritative-browser-snapshot-store'
import { tabApplySubscribeOptions } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'

export function useMobileSessionTabApplication(scope: MobileSessionTerminalListModel) {
  const {
    hostId,
    worktreeId,
    setTerminals,
    terminalsRef,
    setSessionTabs,
    setFileDocs,
    sessionTabsRef,
    appliedSnapshotMarkerRef,
    appliedSessionTabsRevisionRef,
    closedTabTombstonesRef,
    closingTerminalTabsRef,
    terminalRowHandlesRef,
    setTerminalsLoaded,
    setActiveHandle,
    setActiveSessionTabId,
    activeSessionTabIdRef,
    selectedSessionTabIdRef,
    markdownDocsRef,
    terminalDiagnosticsRef,
    activeHandleRef,
    visibleTerminalHandlesRef,
    activeSessionTabTypeRef,
    pendingSelectionRef,
    pendingBrowserFocusPageIdRef,
    initialSessionAutoCreateRef,
    unsubscribeTerminal,
    subscribeToTerminal,
    awaitingInitialRouteOpenRef,
    lastKnownTerminalCountRef,
    clientRef,
    creatingTerminalRef,
    setCreating,
    setSplitTerminalHandles
  } = scope
  const { applySenderResult, ...senderSync } = useMobileSessionSenderSync(hostId, worktreeId)
  const { record, ...browserAuthority } = useAuthoritativeBrowserSnapshot(hostId, worktreeId)
  const draftOwnershipRef = useRef<DraftTabOwnership | null>(null)
  const acceptSessionSnapshot = snapshotGate.useSessionSnapshotGate()
  const applySessionTabs = useCallback(
    (
      result: SessionTabsResult,
      source?: 'list' | 'stream',
      listFence?: number
    ): SessionTabsApplyOutcome<MobileSessionTab> => {
      if (!acceptSessionSnapshot(result, appliedSnapshotMarkerRef.current)) {
        applySenderResult(result, source === 'list' ? 'superseded-list' : source, listFence)
        return { accepted: false }
      }
      applySenderResult(result, source, listFence)
      const hostTabs = snapshotGate.keepChatsHostCannotRead(result, sessionTabsRef.current)
      const applicationRevision = ++appliedSessionTabsRevisionRef.current
      const now = Date.now()
      let nextTabs = withRememberedNativeChatIdentity(
        withSessionTabStatusReceipts(
          snapshotGate.applyClosedTabTombstones(hostTabs, closedTabTombstonesRef.current, now),
          sessionTabsRef.current,
          now
        ),
        sessionTabsRef.current
      )
      const currentSessionTabs = sessionTabsRef.current
      const orphanedDraftTabs = orphanedMarkdownDraftTabs(
        nextTabs,
        currentSessionTabs,
        markdownDocsRef.current,
        activeSessionTabIdRef.current
      )
      if (orphanedDraftTabs.length > 0) {
        nextTabs = [...orphanedDraftTabs, ...nextTabs]
      }
      const phoneOwnedTabIds = trackPhoneOwnedDraftTabs(
        draftOwnershipRef,
        `${hostId}\0${worktreeId}`,
        result.tabs,
        currentSessionTabs
      )
      const selectionClaims = [
        activeSessionTabIdRef.current,
        pendingSelectionTabId(pendingSelectionRef.current)
      ].filter((id): id is string => id !== null)
      if (
        result.tabs.length > 0 &&
        snapshotGate.confirmsMirroredTabSelection(result.publicationEpoch) &&
        !result.clientHostedPagesUnreconciled &&
        !result.agentSessionsUnverifiable
      ) {
        pruneMobileNativeChatTabDrafts(hostId, worktreeId, [
          ...[...result.tabs, ...nextTabs].map((tab) => tab.id),
          ...phoneOwnedTabIds,
          ...selectionClaims
        ])
      }
      const previousTabsById = new Map(currentSessionTabs.map((tab) => [tab.id, tab]))
      const changedFileTabIds: string[] = []
      for (const tab of nextTabs) {
        const previous = previousTabsById.get(tab.id)
        if (
          tab.type === 'file' &&
          previous?.type === 'file' &&
          !terminalRecords.mobileFileTabsReadSameDocument(previous, tab)
        ) {
          changedFileTabIds.push(tab.id)
        }
      }
      if (changedFileTabIds.length > 0) {
        setFileDocs((prev) => {
          const next = new Map(prev)
          for (const id of changedFileTabIds) {
            next.delete(id)
          }
          return next
        })
      }
      sessionTabsRef.current = nextTabs
      initialSessionAutoCreateRef.current.sawSessionTabs ||= nextTabs.length > 0
      const terminalRows = paneLayout.followTerminalRows(terminalRowHandlesRef.current, nextTabs)
      terminalRowHandlesRef.current = terminalRows.handles
      rememberClosingTerminalHandles(closingTerminalTabsRef.current, terminalRows.handles)
      if (terminalRows.replaced.size > 0) {
        setSplitTerminalHandles((pair) =>
          paneLayout.withReplacedTerminalHandles(pair, terminalRows.replaced)
        )
      }
      // Avoid identical snapshot state updates that would tear down and replay subscriptions.
      setSessionTabs((prev) =>
        terminalRecords.mobileSessionTabsEqual(prev, nextTabs) ? prev : nextTabs
      )
      record(result, applicationRevision)
      const terminalTabs = terminalRecords.getTerminalRecordsFromSessionTabs(nextTabs)
      const mergedTerminalsForActive = terminalRecords.mergeTerminalRecordsByCurrentOrder(
        terminalTabs,
        terminalsRef.current
      )
      terminalsRef.current = mergedTerminalsForActive
      setTerminals((prev) =>
        terminalRecords.terminalRecordsEqual(prev, mergedTerminalsForActive)
          ? prev
          : mergedTerminalsForActive
      )
      lastKnownTerminalCountRef.current = Math.max(
        lastKnownTerminalCountRef.current,
        terminalTabs.length
      )
      setTerminalsLoaded(true)
      const outcome = { accepted: true as const, effectiveTabs: nextTabs, applicationRevision }

      const followsHost = result.navigationIntent === 'follow'
      if (followsHost) {
        pendingSelectionRef.current = withoutPendingHandle(
          pendingSelectionRef.current?.kind === 'launched' ? null : pendingSelectionRef.current
        )
        pendingBrowserFocusPageIdRef.current = null
      } else {
        const pending = pendingSelectionRef.current
        const launch = resolveLaunchedSelection(pending, nextTabs)
        pendingSelectionRef.current = launch.selection
        if (launch.landedTabId && pending?.kind === 'launched') {
          // Release creation when its tab lands; prompt delivery can delay the reply by a minute.
          releaseTerminalCreateLock({ creatingTerminalRef, setCreating }, pending.lock)
        }
        if (launch.landedTabId && clientRef.current) {
          // Launches carry no navigation; persist the pick or this device stays on its old host tab.
          void activateMobileSessionTab(clientRef.current, {
            worktree: `id:${result.worktree}`,
            tabId: launch.landedTabId,
            notifyClients: false,
            navigation: 'caller',
            intent: 'user'
          }).catch(() => {})
        }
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
      if (resolved.clearPendingActiveSessionTabId) {
        const localAck =
          !followsHost &&
          nextTabs.find((tab) => tab.isActive)?.id === pendingActiveSessionTabId &&
          !snapshotGate.confirmsMirroredTabSelection(result.publicationEpoch)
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
            !snapshotGate.confirmsMirroredTabSelection(result.publicationEpoch)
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
          setActiveHandle(pendingActiveTerminalHandle)
          subscribeToTerminal(pendingActiveTerminalHandle, { intent: 'user' })
          return outcome
        } else {
          pendingSelectionRef.current = withoutPendingHandle(pendingSelectionRef.current)
        }
      }
      terminalDiagnosticsRef.current.tabsApplied(result, nextTabs, active, selectionSource)
      if (!resolved.retainSelectedSessionTabId || active !== resolved.activeTab) {
        selectedSessionTabIdRef.current = active?.id ?? null
      }
      activeSessionTabTypeRef.current = active?.type ?? null
      activeSessionTabIdRef.current = active?.id ?? null
      setActiveSessionTabId(active?.id ?? null)
      if (active) {
        const isInitialRouteOpen = awaitingInitialRouteOpenRef.current
        awaitingInitialRouteOpenRef.current = false
        const nextHandle =
          active.type === 'terminal' && typeof active.terminal === 'string' ? active.terminal : null
        const previous = activeHandleRef.current
        if (
          previous &&
          previous !== nextHandle &&
          !paneLayout.keepsTerminalPaneVisible(previous, visibleTerminalHandlesRef?.current)
        ) {
          unsubscribeTerminal(previous)
        }
        activeHandleRef.current = nextHandle
        setActiveHandle(nextHandle)
        if (nextHandle) {
          const explicit =
            isInitialRouteOpen ||
            pendingActiveTerminalHandle === nextHandle ||
            (pendingActiveSessionTabId !== null && active.id === pendingActiveSessionTabId)
          subscribeToTerminal(nextHandle, tabApplySubscribeOptions(explicit, followsHost))
        }
      }
      return outcome
    },
    [
      hostId,
      applySenderResult,
      record,
      worktreeId,
      subscribeToTerminal,
      unsubscribeTerminal,
      setSplitTerminalHandles
    ]
  )
  return { applySessionTabs, ...browserAuthority, ...senderSync }
}

export type MobileSessionTabApplicationModel = MobileSessionTerminalListModel &
  ReturnType<typeof useMobileSessionTabApplication>
