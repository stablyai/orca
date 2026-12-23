import { keepsTerminalPaneVisible } from '../../terminal/session/pane-layout/mobile-terminal-pane-layout'
import { useCallback } from 'react'
import { STARTUP_CWD_FALLBACK_SENTENCE } from '../../../../src/shared/shell/launch/startup-cwd-fallback'
import { isCachedActiveDocumentRetap } from '../../files/session-documents/mobile-session-active-document-retap'
import { pendingSelectionTabId } from './pending-session-selection'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import { activatedAtWorkspaceRoot } from '../../terminal/session/mobile-session-terminal-reply-schema'
import { setPendingOpenTarget } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import type { MobileSessionTab } from './mobile-session-tabs'
import type { MobileSessionKeyboardStateModel } from '../../terminal/session/input-controls/use-mobile-session-keyboard-state'

export type SwitchSessionTabOptions = {
  activate?: boolean
  /** Restore the previous selection even across a disconnect or tab closure. */
  restoreOnFailure?: boolean
  onActivationFailed?: () => void
}

export function useMobileSessionTabSwitching(scope: MobileSessionKeyboardStateModel) {
  const {
    worktreeId,
    client,
    sessionTabs,
    setActiveHandle,
    setSplitTerminalHandles,
    setActiveSessionTabId,
    activeSessionTabId,
    markdownDocs,
    fileDocs,
    orphanedMarkdownTabIdsRef,
    terminalUnsubsRef,
    subscribingHandlesRef,
    terminalDiagnosticsRef,
    activeHandleRef,
    activeSessionTabIdRef,
    pendingBrowserFocusPageIdRef,
    tabSwitchSeqRef,
    visibleTerminalHandlesRef,
    activeSessionTabTypeRef,
    pendingSelectionRef,
    switchSessionTabRef,
    unsubscribeTerminal,
    subscribeToTerminal,
    readMarkdownTab,
    readFileTab,
    showToast
  } = scope
  const activateTab = useCallback(
    (tabId: string, options?: SwitchSessionTabOptions) => {
      if (!client || options?.activate === false) {
        return
      }
      const switchSeq = tabSwitchSeqRef.current
      const previousActiveTabId = activeSessionTabIdRef.current
      const pending = pendingSelectionRef.current
      const notifyFailure = () => {
        if (!options?.onActivationFailed || tabSwitchSeqRef.current !== switchSeq) {
          return
        }
        const current = pendingSelectionRef.current
        const activeId = activeSessionTabIdRef.current
        if (options.restoreOnFailure) {
          // A snapshot can remove the id and handle independently.
          if (
            !current ||
            pendingSelectionTabId(current) === tabId ||
            (current.kind === 'terminal' &&
              pending?.kind === 'terminal' &&
              current.handle === pending.handle)
          ) {
            options.onActivationFailed()
          }
        } else if (
          client.getState() === 'connected' &&
          (current === pending ||
            (!current && (activeId === tabId || activeId === previousActiveTabId)))
        ) {
          options.onActivationFailed()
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
          if (!response.ok) {
            notifyFailure()
          } else if (activatedAtWorkspaceRoot(response.result)) {
            showToast(STARTUP_CWD_FALLBACK_SENTENCE, 1800)
          }
        })
        .catch(notifyFailure)
    },
    [client, showToast, worktreeId]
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
      if (prev && prev !== handle) {
        if (!keepsTerminalPaneVisible(prev, visibleTerminalHandlesRef?.current)) {
          unsubscribeTerminal(prev)
        }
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

  const switchSessionTab = useCallback(
    (tab: MobileSessionTab, options?: SwitchSessionTabOptions) => {
      if (isCachedActiveDocumentRetap(tab, activeSessionTabId, { markdownDocs, fileDocs })) {
        return
      }
      pendingBrowserFocusPageIdRef.current = null
      if (tab.type === 'terminal') {
        if (typeof tab.terminal === 'string') {
          if (
            tab.id === activeSessionTabId &&
            tab.terminal === activeHandleRef.current &&
            (terminalUnsubsRef.current.has(tab.terminal) ||
              subscribingHandlesRef.current.has(tab.terminal))
          ) {
            tabSwitchSeqRef.current += 1
            const pending = pendingSelectionRef.current
            if (pending?.kind === 'tab' && pending.tabId === tab.id && pending.fallbackTabId) {
              // A notification can pick the chat Back is still verifying.
              pendingSelectionRef.current = { kind: 'tab', tabId: tab.id }
              activateTab(tab.id, options)
            }
            subscribeToTerminal(tab.terminal, { intent: 'user' })
            return
          }
          switchTab(tab.terminal, options)
          return
        }
        tabSwitchSeqRef.current += 1
        terminalDiagnosticsRef.current.tabSwitch('terminal', tab.id, true)
        pendingSelectionRef.current = { kind: 'tab', tabId: tab.id }
        setPendingOpenTarget(scope, tab.id)
        activeSessionTabTypeRef.current = 'terminal'
        setActiveSessionTabId(tab.id)
        const prev = activeHandleRef.current
        if (prev) {
          if (!keepsTerminalPaneVisible(prev, visibleTerminalHandlesRef?.current)) {
            unsubscribeTerminal(prev)
          }
        }
        activeHandleRef.current = null
        setActiveHandle(null)
        activateTab(tab.id, options)
        return
      }

      tabSwitchSeqRef.current += 1
      terminalDiagnosticsRef.current.tabSwitch(tab.type, tab.id, false)
      pendingSelectionRef.current = { kind: 'tab', tabId: tab.id }
      setPendingOpenTarget(scope, false)
      activeSessionTabTypeRef.current = tab.type
      setActiveSessionTabId(tab.id)
      const prev = activeHandleRef.current
      if (prev) {
        if (!keepsTerminalPaneVisible(prev, visibleTerminalHandlesRef?.current)) {
          unsubscribeTerminal(prev)
        }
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
        void readFileTab(tab)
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
      fileDocs,
      markdownDocs,
      readFileTab,
      readMarkdownTab,
      subscribeToTerminal,
      switchTab,
      unsubscribeTerminal
    ]
  )
  switchSessionTabRef.current = switchSessionTab
  return {
    switchTab,
    switchSessionTab
  }
}

export type MobileSessionTabSwitchingModel = MobileSessionKeyboardStateModel &
  ReturnType<typeof useMobileSessionTabSwitching>
