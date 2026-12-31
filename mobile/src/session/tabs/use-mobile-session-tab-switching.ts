import type {
  MobileSessionTabSwitchingScope,
  SwitchSessionTabOptions
} from './mobile-session-tab-switching-scope'
import { keepsTerminalPaneVisible } from '../../terminal/session/pane-layout/mobile-terminal-pane-layout'
import { useCallback } from 'react'
import { STARTUP_CWD_FALLBACK_SENTENCE } from '#shared/shell/launch/startup-cwd-fallback'
import { isCachedActiveDocumentRetap } from '../../files/session-documents/mobile-session-active-document-retap'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import {
  CHAT_RETURN_VERIFY_MS,
  type LateChatConfirmation,
  keepReturnedFile,
  pendingSelectionTabId
} from './pending-session-selection'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import { activatedAtWorkspaceRoot } from '../../terminal/session/mobile-session-terminal-reply-schema'
import { setPendingOpenTarget } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import type { MobileSessionTab } from './mobile-session-tabs'

export type { SwitchSessionTabOptions } from './mobile-session-tab-switching-scope'

export function useMobileSessionTabSwitching(scope: MobileSessionTabSwitchingScope) {
  const { worktreeId } = scope.route
  const { client } = scope.connection
  const {
    sessionTabs,
    setActiveHandle,
    setActiveSessionTabId,
    activeSessionTabId,
    activeSessionTabIdRef,
    selectedSessionTabIdRef,
    tabSwitchSeqRef
  } = scope.tabState
  const { setSplitTerminalHandles, visibleTerminalHandlesRef } = scope.panes
  const { markdownDocs, fileDocs } = scope.documents
  const { pendingTab, setPendingTab } = scope.creation
  const { orphanedMarkdownTabIdsRef } = scope.tabApplication
  const { terminalUnsubsRef, subscribingHandlesRef, terminalDiagnosticsRef } = scope.streams
  const {
    activeHandleRef,
    pendingBrowserFocusPageIdRef,
    linkTabRef,
    activeSessionTabTypeRef,
    pendingSelectionRef,
    switchSessionTabRef
  } = scope.selection
  const { fetchSessionTabs } = scope.tabReconciliation
  const { unsubscribeTerminal } = scope.subscriptions
  const { subscribeToTerminal } = scope.terminalSubscriber
  const { readMarkdownTab, readFileTab } = scope.documentReaders
  const { showToast } = scope.feedback
  const verifyChatReturn = useCallback(
    async (tabId: string, fallbackTabId: string, lateConfirmation?: LateChatConfirmation) => {
      const recovery = { kind: 'tab' as const, tabId, fallbackTabId, lateConfirmation }
      pendingSelectionRef.current = recovery
      selectedSessionTabIdRef.current = fallbackTabId
      await fetchSessionTabs('after-activation')
      if (pendingSelectionRef.current !== recovery) {
        return
      }
      await fetchSessionTabs('after-activation')
      // Give the existing two-second poll a short chance if both lists were inconclusive.
      if (pendingSelectionRef.current === recovery) {
        pendingSelectionRef.current = {
          ...recovery,
          retryUntil: Date.now() + CHAT_RETURN_VERIFY_MS
        }
      }
    },
    [fetchSessionTabs]
  )
  const activateTab = useCallback(
    (tabId: string, options?: SwitchSessionTabOptions) => {
      if (!client || options?.activate === false) {
        return
      }
      const switchSeq = tabSwitchSeqRef.current
      const previousActiveTabId = activeSessionTabIdRef.current
      const pending = pendingSelectionRef.current
      const notifyFailure = (lateConfirmation?: LateChatConfirmation) => {
        if (!options || tabSwitchSeqRef.current !== switchSeq) {
          return
        }
        const current = pendingSelectionRef.current
        const activeId = activeSessionTabIdRef.current
        if (options.fallbackTabId) {
          // The host may already have confirmed the chat or a newer tab the user created.
          if (!current && activeId && activeId !== options.fallbackTabId) {
            return
          }
          // A snapshot can remove the id and handle independently.
          if (
            !current ||
            pendingSelectionTabId(current) === tabId ||
            (current.kind === 'terminal' &&
              pending?.kind === 'terminal' &&
              current.handle === pending.handle)
          ) {
            void verifyChatReturn(tabId, options.fallbackTabId, lateConfirmation)
            options.onActivationFailed?.()
          }
        } else if (
          client.getState() === 'connected' &&
          (current === pending ||
            (!current && (activeId === tabId || activeId === previousActiveTabId)))
        ) {
          options.onActivationFailed?.()
        }
      }
      void activateMobileSessionTab(client, {
        worktree: `id:${worktreeId}`,
        tabId,
        notifyClients: false,
        navigation: 'caller',
        intent: 'user'
      })
        .then((response) => {
          const confirming = pending?.kind === 'tab' && pending.confirmingReturn
          if (!response.ok) {
            // A tap on the still-visible chat cannot settle the earlier Back request.
            notifyFailure(confirming ? options?.lateConfirmation : undefined)
          } else {
            if (
              confirming &&
              tabSwitchSeqRef.current === switchSeq &&
              pendingSelectionRef.current === pending
            ) {
              pendingSelectionRef.current = { kind: 'tab', tabId }
            }
            if (activatedAtWorkspaceRoot(response.result)) {
              showToast(STARTUP_CWD_FALLBACK_SENTENCE, 1800)
            }
          }
        })
        .catch((error: unknown) =>
          notifyFailure(
            options?.lateConfirmation ?? (isRpcDeliveryUnknown(error) ? 'pending' : undefined)
          )
        )
    },
    [client, showToast, verifyChatReturn, worktreeId]
  )
  // Silent: only the sidebar row the user taps buzzes, never a landing tab, link or split focus.
  // Why: unsubscribe restores old dims (clears phone-fit banner); resubscribe phone-fits the new one.
  const switchTab = useCallback(
    (handle: string, options?: SwitchSessionTabOptions) => {
      pendingBrowserFocusPageIdRef.current = null
      tabSwitchSeqRef.current += 1
      const matchingTab = sessionTabs.find(
        (tab): tab is Extract<MobileSessionTab, { type: 'terminal' }> =>
          tab.type === 'terminal' && tab.terminal === handle
      )
      terminalDiagnosticsRef.current.tabSwitch('terminal', matchingTab?.id ?? '', false, handle)
      pendingSelectionRef.current = { kind: 'terminal', handle, tabId: matchingTab?.id ?? null }
      activeSessionTabTypeRef.current = 'terminal'
      setActiveSessionTabId(matchingTab?.id ?? null)
      const visible = visibleTerminalHandlesRef?.current
      if (visible?.length === 2 && !visible.includes(handle)) {
        const pair = [handle, visible[0]]
        visibleTerminalHandlesRef.current = pair
        setSplitTerminalHandles(pair)
      }
      const prev = activeHandleRef.current
      activeHandleRef.current = handle
      setActiveHandle(handle)
      if (
        prev &&
        prev !== handle &&
        !keepsTerminalPaneVisible(prev, visibleTerminalHandlesRef?.current)
      ) {
        unsubscribeTerminal(prev)
      }
      // Force a fresh subscribe even if eagerly subscribed without viewport
      if (
        terminalUnsubsRef.current.has(handle) &&
        (visibleTerminalHandlesRef?.current.length ?? 0) < 2
      ) {
        unsubscribeTerminal(handle)
      }
      subscribeToTerminal(handle, { intent: 'user' })
      if (matchingTab) {
        activateTab(matchingTab.id, options)
      }
    },
    [activateTab, sessionTabs, setSplitTerminalHandles, subscribeToTerminal, unsubscribeTerminal]
  )

  const showSessionTab = useCallback(
    (tab: MobileSessionTab, options?: SwitchSessionTabOptions) => {
      // Any pick, the current tab included, keeps a new tab still opening behind it.
      if (pendingSelectionRef.current?.kind === 'launched') {
        pendingSelectionRef.current = null
      }
      if (isCachedActiveDocumentRetap(tab, activeSessionTabId, { markdownDocs, fileDocs })) {
        tabSwitchSeqRef.current += 1
        pendingBrowserFocusPageIdRef.current = null
        keepReturnedFile(pendingSelectionRef, tab.id)
        return
      }
      const previous = pendingSelectionRef.current
      if (
        previous?.kind === 'returned-file' &&
        previous.until > Date.now() &&
        previous.chatId === tab.id &&
        previous.fileId === options?.fallbackTabId
      ) {
        options = { ...options, lateConfirmation: previous.until }
      }
      const { pageId: linkPageId, onShow } = linkTabRef.current
      if (
        linkPageId !== null &&
        linkPageId === pendingBrowserFocusPageIdRef.current &&
        tab.type === 'browser' &&
        tab.browserPageId === linkPageId
      ) {
        onShow?.(tab.id)
      }
      pendingBrowserFocusPageIdRef.current = null
      const samePick =
        tab.id === activeSessionTabId && previous?.kind === 'tab' && previous.tabId === tab.id
      if (samePick && previous.fallbackTabId && options?.activate !== false) {
        if (client) {
          // Retry the visible chat without consuming the file's remaining Back action.
          pendingSelectionRef.current = { kind: 'tab', tabId: tab.id, confirmingReturn: true }
          activateTab(tab.id, {
            ...options,
            fallbackTabId: previous.fallbackTabId,
            lateConfirmation: previous.lateConfirmation
          })
          if (tab.type === 'terminal' && typeof tab.terminal === 'string') {
            subscribeToTerminal(tab.terminal, { intent: 'user' })
          }
        }
        return
      }
      if (tab.type === 'terminal') {
        if (typeof tab.terminal === 'string') {
          if (
            tab.id === activeSessionTabId &&
            tab.terminal === activeHandleRef.current &&
            (terminalUnsubsRef.current.has(tab.terminal) ||
              subscribingHandlesRef.current.has(tab.terminal))
          ) {
            const confirmingReturn = samePick && previous.confirmingReturn
            if (!confirmingReturn) {
              tabSwitchSeqRef.current += 1
            }
            subscribeToTerminal(tab.terminal, { intent: 'user' })
            // A chat painted from the phone's copy is already shown, but the host never heard it was opened.
            if (!confirmingReturn && !tab.isActive) {
              pendingSelectionRef.current = {
                kind: 'terminal',
                handle: tab.terminal,
                tabId: tab.id
              }
              activateTab(tab.id, options)
            }
            return
          }
          switchTab(tab.terminal, options)
          return
        }
        tabSwitchSeqRef.current += 1
        terminalDiagnosticsRef.current.tabSwitch('terminal', tab.id, true)
        pendingSelectionRef.current = { kind: 'tab', tabId: tab.id }
        setPendingOpenTarget(scope.subscriptions, tab.id)
        activeSessionTabTypeRef.current = 'terminal'
        setActiveSessionTabId(tab.id)
        const prev = activeHandleRef.current
        if (prev && !keepsTerminalPaneVisible(prev, visibleTerminalHandlesRef?.current)) {
          unsubscribeTerminal(prev)
        }
        activeHandleRef.current = null
        setActiveHandle(null)
        activateTab(tab.id, options)
        return
      }

      tabSwitchSeqRef.current += 1
      terminalDiagnosticsRef.current.tabSwitch(tab.type, tab.id, false)
      pendingSelectionRef.current = { kind: 'tab', tabId: tab.id }
      setPendingOpenTarget(scope.subscriptions, false)
      activeSessionTabTypeRef.current = tab.type
      setActiveSessionTabId(tab.id)
      const prev = activeHandleRef.current
      if (prev && !keepsTerminalPaneVisible(prev, visibleTerminalHandlesRef?.current)) {
        unsubscribeTerminal(prev)
      }
      activeHandleRef.current = null
      setActiveHandle(null)
      if (!orphanedMarkdownTabIdsRef?.current.has(tab.id)) {
        activateTab(tab.id, options)
      }
      if (tab.type === 'browser') {
        return
      }
      if (tab.type === 'file') {
        void readFileTab(tab, options?.wakeWslDistro)
        return
      }
      if (tab.type === 'agent-session') {
        return
      }
      if (orphanedMarkdownTabIdsRef?.current.has(tab.id)) {
        return
      }
      const cached = markdownDocs.get(tab.id)
      if (cached?.status === 'ready' && cached.isDirty) {
        return
      }
      // Revisit rereads clean desktop saves because tab snapshots lack a reliable document version; preserve phone drafts.
      void readMarkdownTab(tab)
    },
    [
      activateTab,
      activeSessionTabId,
      client,
      fileDocs,
      markdownDocs,
      readFileTab,
      readMarkdownTab,
      subscribeToTerminal,
      switchTab,
      unsubscribeTerminal
    ]
  )
  const switchSessionTab = useCallback(
    (tab: MobileSessionTab, options?: SwitchSessionTabOptions) => {
      if (!options?.landing) {
        setPendingTab(null)
        showSessionTab(tab, options)
        return
      }
      const coveredTabId = activeSessionTabIdRef.current
      const switchSeq = tabSwitchSeqRef.current
      const launch = pendingSelectionRef.current
      const openingPageId = pendingBrowserFocusPageIdRef.current
      setPendingTab((shown) =>
        shown?.fromTabId === coveredTabId ? { ...shown, fromTabId: tab.id } : null
      )
      showSessionTab(tab, options)
      if (pendingTab?.fromTabId === coveredTabId) {
        tabSwitchSeqRef.current = switchSeq
      }
      pendingBrowserFocusPageIdRef.current = openingPageId
      if (launch?.kind === 'launched') {
        pendingSelectionRef.current = launch
        selectedSessionTabIdRef.current = tab.id
      }
    },
    [pendingTab, setPendingTab, showSessionTab]
  )
  switchSessionTabRef.current = switchSessionTab
  return { switchTab, switchSessionTab }
}
