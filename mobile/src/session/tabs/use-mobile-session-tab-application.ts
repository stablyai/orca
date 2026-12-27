import {
  followTerminalRows,
  withReplacedTerminalHandles
} from '../../terminal/session/pane-layout/mobile-terminal-pane-layout'
import { dropClosedDocuments } from '../../files/session-documents/mobile-session-document-read-settlement'
import { useOrphanedMarkdownDrafts } from '../../files/session-documents/use-orphaned-markdown-drafts'
import {
  pendingSelectionHandle,
  pendingSelectionTabId,
  pinsLaunchedTerminal,
  resolveLaunchedSelection,
  withoutPendingHandle,
  withoutPendingTabId
} from './pending-session-selection'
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
import { hostSnapshotAffirmsWorktreeContents } from '../../../../src/shared/remote-runtime/session-graph/host-session-snapshot-authority'
import {
  applyActiveTabTerminalSelection,
  clearPendingTerminalSelection,
  dropExitedTerminalPick,
  releaseUnlistedActiveTerminal,
  setPendingOpenTarget
} from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'

export function useMobileSessionTabApplication(scope: MobileSessionTerminalListModel) {
  const {
    hostId,
    worktreeId,
    setTerminals,
    terminalsRef,
    setSessionTabs,
    sessionTabsRef,
    setActiveSessionTabId,
    activeSessionTabIdRef,
    selectedSessionTabIdRef,
    activeHandleRef,
    activeSessionTabTypeRef,
    pendingSelectionRef,
    unsubscribeTerminal,
    setSplitTerminalHandles
  } = scope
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
  const applySessionTabs = useCallback(
    (
      result: SessionTabsResult,
      source?: 'list' | 'stream',
      listFence?: number
    ): SessionTabsApplyOutcome<MobileSessionTab> => {
      const s = scopeRef.current
      if (!acceptSessionSnapshot(result, s.appliedSnapshotMarkerRef.current)) {
        applySenderResult(result, source === 'list' ? 'superseded-list' : source, listFence)
        return { accepted: false }
      }
      applySenderResult(result, source, listFence)
      const hostTabs = keepChatsHostCannotRead(result, sessionTabsRef.current)
      const applicationRevision = ++s.appliedSessionTabsRevisionRef.current
      const now = Date.now()
      let nextTabs = withRememberedNativeChatIdentity(
        withSessionTabStatusReceipts(
          applyClosedTabTombstones(hostTabs, s.closedTabTombstonesRef.current, now),
          sessionTabsRef.current,
          now
        ),
        sessionTabsRef.current
      )
      const currentSessionTabs = sessionTabsRef.current
      const followsHost = result.navigationIntent === 'follow'
      const orphanedDraftTabs = mergeOrphanedMarkdownTabs(nextTabs, currentSessionTabs)
      if (orphanedDraftTabs.length > 0) {
        nextTabs = [
          ...(followsHost
            ? orphanedDraftTabs.map((tab) => ({ ...tab, isActive: false }))
            : orphanedDraftTabs),
          ...nextTabs
        ]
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
        confirmsMirroredTabSelection(result.publicationEpoch) &&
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
          !mobileFileTabsReadSameDocument(previous, tab)
        ) {
          changedFileTabIds.push(tab.id)
        }
      }
      if (changedFileTabIds.length > 0) {
        s.setFileDocs((prev) => {
          const next = new Map(prev)
          for (const id of changedFileTabIds) {
            next.delete(id)
          }
          return next
        })
      }
      if (fromHost && hostSnapshotAffirmsWorktreeContents(result)) {
        const openTabIds = new Set(nextTabs.map((tab) => tab.id))
        s.documents.setFileDocs((prev) => dropClosedDocuments(prev, openTabIds))
        s.documents.setMarkdownDocs((prev) => dropClosedDocuments(prev, openTabIds))
      }
      sessionTabsRef.current = nextTabs
      s.initialSessionAutoCreateRef.current.sawSessionTabs ||= nextTabs.length > 0
      if (nextTabs.length === 0 && hostSnapshotAffirmsWorktreeContents(result)) {
        dropExitedTerminalPick(s, s.terminalRowHandlesRef.current)
      }
      const terminalRows = followTerminalRows(s.terminalRowHandlesRef.current, nextTabs)
      s.terminalRowHandlesRef.current = terminalRows.handles
      rememberClosingTerminalHandles(s.closingTerminalTabsRef.current, terminalRows.handles)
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
      s.lastKnownTerminalCountRef.current = Math.max(
        s.lastKnownTerminalCountRef.current,
        terminalTabs.length
      )
      s.setTerminalsLoaded(true)
      const outcome = { accepted: true as const, effectiveTabs: nextTabs, applicationRevision }

      const arrivedSelection = pendingSelectionRef.current
      if (followsHost) {
        s.tabSwitchSeqRef.current += 1
        clearPendingTerminalSelection(s, true)
        s.pendingBrowserFocusPageIdRef.current = null
      } else {
        const pending = pendingSelectionRef.current
        const launch = resolveLaunchedSelection(pending, nextTabs)
        pendingSelectionRef.current = launch.selection
        if (launch.landed && pending?.kind === 'launched') {
          // Release creation when its tab lands; prompt delivery can delay the reply by a minute.
          releaseTerminalCreateLock(s, pending.lock)
          // Pin before arming the open target: choosing the terminal view clears it as an explicit open.
          if (pinsLaunchedTerminal(pending, launch.landed, s.nativeChatController)) {
            s.nativeChatController.setTabView(launch.landed.id, 'terminal')
          }
          setPendingOpenTarget(s, launch.landed.id)
        }
        if (launch.landed && s.clientRef.current) {
          // Launches carry no navigation; persist the pick or this device stays on its old host tab.
          void activateMobileSessionTab(s.clientRef.current, {
            worktree: `id:${result.worktree}`,
            tabId: launch.landed.id,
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
          !confirmsMirroredTabSelection(result.publicationEpoch)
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
            !confirmsMirroredTabSelection(result.publicationEpoch)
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
          s.setActiveHandle(pendingActiveTerminalHandle)
          s.subscribeToTerminal(pendingActiveTerminalHandle)
          return outcome
        } else {
          clearPendingTerminalSelection(s)
        }
      }
      s.terminalDiagnosticsRef.current.tabsApplied(result, nextTabs, active, selectionSource)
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
      } else if (hostSnapshotAffirmsWorktreeContents(result)) {
        releaseUnlistedActiveTerminal(scopeRef.current, arrivedSelection, unsubscribeTerminal)
      }
      return outcome
    },
    [
      hostId,
      applySenderResult,
      mergeOrphanedMarkdownTabs,
      record,
      worktreeId,
      unsubscribeTerminal,
      setSplitTerminalHandles
    ]
  )
  return { applySessionTabs, ...orphanedMarkdownDrafts, ...browserAuthority, ...senderSync }
}

export type MobileSessionTabApplicationModel = MobileSessionTerminalListModel &
  ReturnType<typeof useMobileSessionTabApplication>
