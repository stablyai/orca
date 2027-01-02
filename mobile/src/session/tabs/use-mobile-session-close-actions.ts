import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import {
  SESSION_TABS_CONTINUE_TERMINAL_IN_CHAT_RUNTIME_CAPABILITY,
  SESSION_TAB_CLOSE_MATCHING_TERMINAL_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { SESSION_TAB_CLOSE_PINNED_ERROR } from '../../../../src/shared/workspace-layout/client-views/session-tab-close'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import type { MobileSessionCloseActionsScope } from './mobile-session-close-actions-scope'
import {
  pendingSelectionHandle,
  pendingSelectionTabId,
  withoutPendingHandle,
  withoutPendingTabId
} from './pending-session-selection'
import { sessionTabClose } from './mobile-session-tab-write-operations'
import { createClosingTerminalTab } from './closing-terminal-tab-handles'
import { sessionTerminalClose } from '../../terminal/session/mobile-session-terminal-operations'
import type { MobileSessionTab } from './mobile-session-tabs'
import { asksAboutUnsavedNote } from './unsaved-note-question'
import type { TerminalRecord as Terminal } from '../../terminal/session/inventory/mobile-terminal-records'
import { mobileNativeChatScopeKey } from '../native-chat/conversation/mobile-native-chat-scope-key'
import { giveUpSavedMobileNativeChatDraft } from '../native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import { readMobileNativeChatDraft } from '../native-chat/composer/drafts/mobile-native-chat-draft-table'
import { readMobileNativeChatDraftInputs } from '../native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { readMobileNativeChatOfflineSends } from '../native-chat/composer/delivery/mobile-native-chat-offline-sends'
import { closeMobileNativeChatTabDraft } from '../native-chat/composer/drafts/mobile-native-chat-draft-store'
import { useHostMutation, type HostMutationPhase } from '../../query/host-mutation'
import { translate } from '../../i18n/mobile-i18n'
import {
  captureChatRenameBaseline,
  chatRename,
  terminalRename
} from './mobile-session-rename-mutations'
import { useRouteRelaysCapability } from '../../worktree/execution-hosts/workspace-server-context'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { normalizeAgentSessionConversationName } from '../../../../src/shared/agent-session/conversation-naming/agent-session-conversation-name'
import { failToast } from '../../components/feedback/fail-toast'

function closeFailureMessage(error?: RpcFailure['error']): string {
  const refusal = error?.code === 'runtime_error' ? error.message : error?.code
  if (
    refusal === SESSION_TAB_CLOSE_PINNED_ERROR ||
    refusal === 'terminal_tab_pinned' ||
    refusal === 'tab_pinned'
  ) {
    return translate(
      'session.useCloseActions.closeFailedPinned',
      'Unpin this tab on your computer before closing it here.'
    )
  }
  return error?.code === 'runtime_unavailable'
    ? translate(
        'session.useCloseActions.closeFailedDesktopNotReady',
        "Couldn't close the tab. Orca on your computer is still loading. Try again in a moment."
      )
    : translate('session.useCloseActions.closeFailed', "Couldn't close the tab. Try again.")
}

/** The tab to open when `closing` goes: the first one to its right outside `closingTogether`, else to its left. */
function mobileSessionCloseLanding(
  tabs: readonly MobileSessionTab[],
  closing: string,
  closingTogether: readonly string[]
): MobileSessionTab | undefined {
  const index = tabs.findIndex((candidate) => candidate.id === closing)
  if (index === -1) {
    return undefined
  }
  const staying = (candidate: MobileSessionTab) => !closingTogether.includes(candidate.id)
  return tabs.slice(index + 1).find(staying) ?? tabs.slice(0, index).toReversed().find(staying)
}

// A close may finish after the user reopens a workspace and edits this tab's draft.
function captureDraftClose(scope: string | null) {
  if (!scope) {
    return
  }
  const message = readMobileNativeChatDraft(scope, null)
  const box = readMobileNativeChatDraft(scope)
  const inputs = readMobileNativeChatDraftInputs(scope)
  const queued = readMobileNativeChatOfflineSends(scope)
  return (retired?: boolean) => {
    if (
      message !== readMobileNativeChatDraft(scope, null) ||
      box !== readMobileNativeChatDraft(scope) ||
      inputs !== readMobileNativeChatDraftInputs(scope) ||
      queued !== readMobileNativeChatOfflineSends(scope)
    ) {
      return
    }
    if (retired || giveUpSavedMobileNativeChatDraft(scope, true)) {
      closeMobileNativeChatTabDraft(scope)
    }
  }
}

type CloseTabOptions = {
  expectedTerminal?: string
  ignoreMissing?: boolean
  noteSettled?: boolean
}
type CloseTab = (
  tab: MobileSessionTab,
  closingTogether?: readonly string[],
  options?: CloseTabOptions
) => Promise<boolean>

function closeConnectionStamp(client: RpcClient | null): string {
  return `${client?.getGeneration?.() ?? ''}:${client?.getLastConnectedAt() ?? ''}`
}

function useRoutedTabClose(scope: MobileSessionCloseActionsScope, close: CloseTab) {
  const { hostId, worktreeId } = scope.route
  const { client, hostCapabilities } = scope.connection
  const { sessionTabsRef } = scope.tabState
  // The relay only needs to carry the existing Continue in Chat field.
  const forwardsTerminal = useRouteRelaysCapability(
    SESSION_TABS_CONTINUE_TERMINAL_IN_CHAT_RUNTIME_CAPABILITY
  )
  const supportsExpectedTerminal =
    forwardsTerminal &&
    hostCapabilities?.includes(SESSION_TAB_CLOSE_MATCHING_TERMINAL_RUNTIME_CAPABILITY)
  // Read client epoch through an external store so React Compiler never caches stale getters.
  const subscribe = useCallback(
    (onChange: () => void) => (client ? client.onStateChange(onChange) : () => {}),
    [client]
  )
  const stamp = useSyncExternalStore(subscribe, () => closeConnectionStamp(client))
  // A confirmation can outlive its workspace. Use fresh handlers only within the route that asked.
  const route = useMemo(() => ({ client, hostId, worktreeId }), [client, hostId, worktreeId])
  function showCloseFailed(error?: RpcFailure['error']) {
    failToast(scope.feedback.showToast, closeFailureMessage(error), 2400)
  }
  const handlers = { route, close, showCloseFailed }
  const currentClose = useRef<typeof handlers | null>(null)
  const sameRoute = () => currentClose.current?.route === route
  useLayoutEffect(() => {
    currentClose.current = handlers
    return () => {
      currentClose.current = null
    }
  })
  const closeSessionTab = useCallback<CloseTab>(
    async (...args) => {
      const active = currentClose.current
      if (active?.route !== route) {
        return false
      }
      // A prompt cannot cross a redial or migration. A correlated reply to an earlier send still counts.
      if (closeConnectionStamp(route.client) !== stamp) {
        active.showCloseFailed()
        return false
      }
      return active.close(...args)
    },
    [route, stamp]
  )
  function targetOf(tab: MobileSessionTab, { expectedTerminal, ignoreMissing }: CloseTabOptions) {
    // A new process can occupy the same pane during the prompt or the close round trip.
    const currentRow = () => {
      const owner = currentClose.current?.route
      if (!owner || owner.hostId !== hostId || owner.worktreeId !== worktreeId) {
        return undefined
      }
      return sessionTabsRef.current.find((candidate) => candidate.id === tab.id)
    }
    const stillTarget = (allowGone = false) => {
      const row = currentRow()
      if (!row) {
        return allowGone
      }
      return tab.type === 'terminal'
        ? row.type === 'terminal' && row.terminal === tab.terminal
        : row.type === tab.type
    }
    if (!stillTarget()) {
      if (!ignoreMissing || currentRow()) {
        showCloseFailed()
      }
      return null
    }
    const terminal =
      expectedTerminal ??
      (tab.type === 'terminal' && supportsExpectedTerminal ? tab.terminal : null)
    return { terminal, stillTarget, currentRow }
  }
  return { closeSessionTab, targetOf, sameRoute, showCloseFailed }
}

export function useMobileSessionCloseActions(scope: MobileSessionCloseActionsScope) {
  const { hostId, worktreeId } = scope.route
  const { client } = scope.connection
  const { setTerminals, terminalsRef, closingTerminalTabsRef, terminalRowHandlesRef } =
    scope.terminalState
  const {
    setSessionTabs,
    sessionTabsRef,
    closedTabTombstonesRef,
    setActiveHandle,
    setActiveSessionTabId,
    activeSessionTabIdRef,
    selectedSessionTabIdRef
  } = scope.tabState
  const { setFileDocs, setMarkdownDocs } = scope.documents
  const { forgetLastSessionTab, fetchSessionTabs } = scope.tabReconciliation
  const { renameTarget, setRenameTarget } = scope.sheets
  const { terminalRefs } = scope.streams
  const {
    activeHandleRef,
    activeSessionTabTypeRef,
    pendingSelectionRef,
    pendingBrowserFocusPageIdRef,
    switchSessionTabRef
  } = scope.selection
  const { scheduleDelayedAction } = scope.feedback
  const { unsubscribeTerminal } = scope.subscriptions
  const { subscribeToTerminal } = scope.terminalSubscriber
  const { fetchTerminals } = scope.terminalList
  const terminalRenameWrite = useHostMutation(terminalRename, { hostId, client })
  const chatRenameWrite = useHostMutation(chatRename, { hostId, client })
  const supportsExpectedChatRename = useOptionalRouteCapability(
    AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY
  )
  const { closeSessionTab, targetOf, sameRoute, showCloseFailed } = useRoutedTabClose(
    scope,
    handleCloseSessionTab
  )
  // Throws on refusal so the sheet keeps the typed name and offers Retry.
  async function handleRename(
    value: string,
    onPhase?: (phase: HostMutationPhase) => void
  ): Promise<void> {
    const target = renameTarget
    if (!target) {
      return
    }
    const title = value.trim()
    if ('sessionId' in target) {
      // The host drops what it would strip anyway; a name of only that would save nothing.
      const name = normalizeAgentSessionConversationName(title)
      if (name === null) {
        throw new Error(
          translate('session.useCloseActions.chatNameEmpty', "A chat name can't be empty")
        )
      }
      try {
        await chatRenameWrite.mutate(
          {
            sessionId: target.sessionId,
            worktreeId,
            name,
            ...captureChatRenameBaseline(client, target.sessionId),
            supportsExpectedName: supportsExpectedChatRename
          },
          { onPhase }
        )
      } finally {
        scheduleDelayedAction(() => void fetchSessionTabs(), 300)
      }
    } else {
      try {
        await terminalRenameWrite.mutate(
          { terminal: target.handle, title, worktreeId },
          { onPhase }
        )
        // Only the session tab knows the pane's automatic title after a reset.
        if (title) {
          setTerminals((prev) => {
            const next = prev.map((terminal) =>
              terminal.handle === target.handle ? { ...terminal, title } : terminal
            )
            terminalsRef.current = next
            return next
          })
        }
      } finally {
        const refresh = title ? fetchTerminals : fetchSessionTabs
        scheduleDelayedAction(() => void refresh(), 300)
      }
    }
    // A sheet reopened for another tab while this one was in flight stays open.
    setRenameTarget((current) => (current === target ? null : current))
  }

  async function handleCloseTerminal(target: Terminal) {
    if (!client) {
      return
    }

    try {
      const reply = await sessionTerminalClose.request(client, { terminal: target.handle })
      const response = sessionTerminalClose.interpret(reply)
      if (!response.accepted) {
        showCloseFailed(reply.ok ? undefined : reply.error)
      } else {
        unsubscribeTerminal(target.handle)
        terminalRefs.current.delete(target.handle)
        const next = terminalsRef.current.filter((terminal) => terminal.handle !== target.handle)
        terminalsRef.current = next
        setTerminals(next)
        if (activeHandleRef.current === target.handle) {
          const replacement = next[0] ?? null
          activeHandleRef.current = replacement?.handle ?? null
          pendingSelectionRef.current = replacement
            ? {
                kind: 'terminal',
                handle: replacement.handle,
                tabId: pendingSelectionTabId(pendingSelectionRef.current)
              }
            : withoutPendingHandle(pendingSelectionRef.current)
          setActiveHandle(replacement?.handle ?? null)
          if (replacement) {
            subscribeToTerminal(replacement.handle, { intent: 'user' })
          }
        }
      }
    } catch {
      showCloseFailed()
    }
  }

  const askAboutUnsavedNote = (tab: MobileSessionTab): boolean =>
    asksAboutUnsavedNote(
      scope,
      tab,
      () => void closeSessionTab(tab, undefined, { ignoreMissing: true, noteSettled: true })
    )

  /** True once the host closed the tab. `closingTogether` names every tab going with this one (a
   *  split's panes), so the landing is outside them. */
  async function handleCloseSessionTab(
    tab: MobileSessionTab,
    closingTogether: readonly string[] = [tab.id],
    options: CloseTabOptions = {}
  ): Promise<boolean> {
    if (!options.noteSettled && askAboutUnsavedNote(tab)) {
      return false
    }
    if (!client) {
      return false
    }
    const target = targetOf(tab, options)
    if (!target) {
      return false
    }
    const { terminal, stillTarget, currentRow } = target
    const closeDraft = captureDraftClose(mobileNativeChatScopeKey(hostId, worktreeId, tab.id))
    let closed = false
    const closingTerminal =
      tab.type === 'terminal' ? createClosingTerminalTab(tab, terminalRowHandlesRef.current) : null
    if (closingTerminal) {
      closingTerminalTabsRef.current.add(closingTerminal)
    }
    // Why: closing the open tab lands on its neighbour before the round trip, never on an empty pane.
    const landing =
      activeSessionTabIdRef.current === tab.id
        ? mobileSessionCloseLanding(sessionTabsRef.current, tab.id, closingTogether)
        : undefined
    if (landing) {
      switchSessionTabRef.current?.(landing, { landing: true })
    }
    // A tab that stays open takes you back to it, unless you've moved on since.
    const keepTab = (error?: RpcFailure['error']) => {
      showCloseFailed(error)
      // The latest switch: the one this close captured still thinks the closed tab is open.
      const row = currentRow()
      if (row && landing && activeSessionTabIdRef.current === landing.id) {
        switchSessionTabRef.current?.(row, { landing: true })
      }
    }
    try {
      const reply = await sessionTabClose.request(
        client,
        {
          worktree: `id:${worktreeId}`,
          tabId: tab.id,
          // Why: a tapped tab close is explicit user intent; older hosts strip
          // the unknown field and keep their legacy behavior.
          reason: 'user',
          ...(terminal ? { terminal } : {})
        },
        { failWhenDisconnected: tab.type === 'terminal' }
      )
      const response = sessionTabClose.interpret(reply)
      if (!response.accepted || response.value.refused) {
        if (!sameRoute()) {
          return false
        }
        if (options.ignoreMissing && !reply.ok && reply.error.message === 'tab_not_found') {
          await fetchSessionTabs()
          if (!sameRoute() || !currentRow()) {
            return false
          }
        }
        keepTab(reply.ok ? undefined : reply.error)
      } else if (!stillTarget(true)) {
        // Continue in Chat needs the host's success, but a replacement owns this row now.
        return true
      } else {
        closeDraft?.(response.value.retirementConfirmed)
        if (!sameRoute()) {
          return true
        }
        if (tab.type === 'markdown') {
          setMarkdownDocs((prev) => {
            const doc = prev.get(tab.id)
            if (!doc || (doc.status === 'ready' && doc.isDirty)) {
              return prev
            }
            const next = new Map(prev)
            next.delete(tab.id)
            return next
          })
        }
        if (tab.type === 'file') {
          setFileDocs((prev) => {
            if (!prev.has(tab.id)) {
              return prev
            }
            const next = new Map(prev)
            next.delete(tab.id)
            return next
          })
        }
        const remainingTabs = sessionTabsRef.current.filter((candidate) => candidate.id !== tab.id)
        if (tab.type === 'browser' && tab.browserPageId === pendingBrowserFocusPageIdRef.current) {
          pendingBrowserFocusPageIdRef.current = null
        }
        for (const handle of closingTerminal?.handles ?? []) {
          unsubscribeTerminal(handle)
          terminalRefs.current.delete(handle)
          if (pendingSelectionHandle(pendingSelectionRef.current) === handle) {
            pendingSelectionRef.current = withoutPendingHandle(pendingSelectionRef.current)
          }
        }
        sessionTabsRef.current = remainingTabs
        setSessionTabs(remainingTabs)
        forgetLastSessionTab(tab.id)
        // Tombstone closed tabs until snapshots confirm them; immediate refetch can resurrect a pending close.
        closedTabTombstonesRef.current.set(tab.id, Date.now() + 10_000)
        if (selectedSessionTabIdRef.current === tab.id) {
          selectedSessionTabIdRef.current =
            remainingTabs.find((candidate) => candidate.id === activeSessionTabIdRef.current)?.id ??
            null
        }
        if (pendingSelectionTabId(pendingSelectionRef.current) === tab.id) {
          pendingSelectionRef.current = withoutPendingTabId(pendingSelectionRef.current)
        }
        // Read active identity live: bulk close can reactivate its anchor while an older close closure still names another tab.
        // An empty snapshot published before this reply can leave the ID null or set to the closed terminal's handle.
        const activeTabId = activeSessionTabIdRef.current
        const activeHandle = activeHandleRef.current
        if (
          activeTabId === tab.id ||
          ((activeTabId === null || activeTabId === activeHandle) &&
            activeHandle !== null &&
            closingTerminal?.handles.has(activeHandle))
        ) {
          activeSessionTabTypeRef.current = null
          activeSessionTabIdRef.current = null
          setActiveSessionTabId(null)
          activeHandleRef.current = null
          setActiveHandle(null)
        }
        closed = true
      }
    } catch {
      if (sameRoute()) {
        keepTab()
      }
    } finally {
      if (closingTerminal) {
        closingTerminalTabsRef.current.delete(closingTerminal)
      }
    }
    return closed
  }
  return {
    handleRename,
    terminalRenameWrite,
    chatRenameWrite,
    handleCloseTerminal,
    askAboutUnsavedNote,
    handleCloseSessionTab: closeSessionTab
  }
}
