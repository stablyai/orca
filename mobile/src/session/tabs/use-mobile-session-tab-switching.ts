import { keepsTerminalPaneVisible } from '../../terminal/session/pane-layout/mobile-terminal-pane-layout'
import { useCallback } from 'react'
import { STARTUP_CWD_FALLBACK_SENTENCE } from '../../../../src/shared/shell/launch/startup-cwd-fallback'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { isCachedActiveDocumentRetap } from '../../files/session-documents/mobile-session-active-document-retap'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import { activatedAtWorkspaceRoot } from '../../terminal/session/mobile-session-terminal-reply-schema'
import { setPendingOpenTarget } from '../../terminal/session/streaming/mobile-terminal-stream-subscribe'
import type { MobileSessionTab } from './mobile-session-tabs'
import type { MobileSessionKeyboardStateModel } from '../../terminal/session/input-controls/use-mobile-session-keyboard-state'
import type { OpenTargetScope } from '../../terminal/session/streaming/mobile-terminal-stream-scopes'

export type SwitchSessionTabOptions = {
  activate?: boolean
  /** The user picked this tab, so its diff may start a stopped WSL distro (E9). */
  wakeWslDistro?: boolean
  /** Called if host activation fails while this switch is still the active selection. */
  onActivationFailed?: () => void
}

type MobileSessionTabSwitchingScope = Pick<
  MobileSessionKeyboardStateModel,
  | 'worktreeId'
  | 'client'
  | 'sessionTabs'
  | 'setActiveHandle'
  | 'setSplitTerminalHandles'
  | 'setActiveSessionTabId'
  | 'activeSessionTabId'
  | 'markdownDocs'
  | 'fileDocs'
  | 'orphanedMarkdownTabIdsRef'
  | 'terminalUnsubsRef'
  | 'subscribingHandlesRef'
  | 'terminalDiagnosticsRef'
  | 'activeHandleRef'
  | 'activeSessionTabIdRef'
  | 'pendingBrowserFocusPageIdRef'
  | 'tabSwitchSeqRef'
  | 'visibleTerminalHandlesRef'
  | 'activeSessionTabTypeRef'
  | 'pendingSelectionRef'
  | 'switchSessionTabRef'
  | 'unsubscribeTerminal'
  | 'subscribeToTerminal'
  | 'readMarkdownTab'
  | 'readFileTab'
  | 'showToast'
> &
  OpenTargetScope

export function useMobileSessionTabSwitching(scope: MobileSessionTabSwitchingScope) {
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
  const reportActivation = useCallback(
    (response: RpcResponse) => {
      if (response.ok && activatedAtWorkspaceRoot(response.result)) {
        showToast(STARTUP_CWD_FALLBACK_SENTENCE, 1800)
      }
    },
    [showToast]
  )
  // Silent: only the sidebar row the user taps buzzes, never a landing tab, link or split focus.
  // Why: unsubscribe restores old dims (clears phone-fit banner); resubscribe phone-fits the new one.
  const switchTab = useCallback(
    (handle: string) => {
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
      if (client) {
        if (matchingTab) {
          void activateMobileSessionTab(client, {
            worktree: `id:${worktreeId}`,
            tabId: matchingTab.id,
            notifyClients: false,
            navigation: 'caller',
            intent: 'user'
          })
            .then(reportActivation)
            .catch(() => {})
        }
      }
    },
    [
      client,
      reportActivation,
      sessionTabs,
      setSplitTerminalHandles,
      subscribeToTerminal,
      unsubscribeTerminal,
      worktreeId
    ]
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
            subscribeToTerminal(tab.terminal, { intent: 'user' })
            return
          }
          switchTab(tab.terminal)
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
        if (client && options?.activate !== false) {
          void activateMobileSessionTab(client, {
            worktree: `id:${worktreeId}`,
            tabId: tab.id,
            notifyClients: false,
            navigation: 'caller',
            intent: 'user'
          })
            .then(reportActivation)
            .catch(() => {})
        }
        return
      }

      const switchSeq = ++tabSwitchSeqRef.current
      const previousActiveTabId = activeSessionTabIdRef.current
      const pending = { kind: 'tab' as const, tabId: tab.id }
      terminalDiagnosticsRef.current.tabSwitch(tab.type, tab.id, false)
      pendingSelectionRef.current = pending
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
      if (
        client &&
        options?.activate !== false &&
        !orphanedMarkdownTabIdsRef?.current.has(tab.id)
      ) {
        const onActivationFailed = options?.onActivationFailed
        const notifyFailure = () => {
          const activeId = activeSessionTabIdRef.current
          if (
            onActivationFailed &&
            client.getState() === 'connected' &&
            tabSwitchSeqRef.current === switchSeq &&
            (pendingSelectionRef.current === pending ||
              (pendingSelectionRef.current === null &&
                (activeId === tab.id || activeId === previousActiveTabId)))
          ) {
            onActivationFailed()
          }
        }
        void activateMobileSessionTab(client, {
          worktree: `id:${worktreeId}`,
          tabId: tab.id,
          notifyClients: false,
          navigation: 'caller',
          intent: 'user'
        })
          .then((response) => {
            reportActivation(response)
            if (!response.ok) {
              notifyFailure()
            }
          })
          .catch(notifyFailure)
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
      activeSessionTabId,
      client,
      fileDocs,
      markdownDocs,
      readFileTab,
      readMarkdownTab,
      reportActivation,
      subscribeToTerminal,
      switchTab,
      unsubscribeTerminal,
      worktreeId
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
