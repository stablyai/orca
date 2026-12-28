import { useLayoutEffect, useRef } from 'react'
import { SESSION_TAB_CLOSE_PINNED_ERROR } from '../../../../src/shared/workspace-layout/client-views/session-tab-close'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import { useHostUpdateToast } from '../../host-update-notice/HostUpdateNotice'
import { wouldStopAgent } from './mobile-session-tab-stop'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import {
  decodeHostStatusReply,
  hostConnectionEpoch,
  readHostStatusReply
} from '../../query/host-status-query'
import { parseAppSshPtyId } from '../../../../src/shared/remote-runtime/ssh/ssh-pty-id'
import { SESSION_TAB_CLOSE_MATCHING_TERMINAL_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { SessionTabCloseTerminal } from '../../../../src/shared/workspace-layout/terminal-surfaces/terminal-tab-close'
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
import type { TerminalRecord as Terminal } from '../../terminal/session/inventory/mobile-terminal-records'
import { mobileNativeChatScopeKey } from '../native-chat/conversation/mobile-native-chat-scope-key'
import { closeMobileNativeChatTabDraft } from '../native-chat/composer/drafts/mobile-native-chat-draft-store'
import { useHostMutation, type HostMutationPhase } from '../../query/host-mutation'
import { translate } from '../../i18n/mobile-i18n'
import {
  captureChatRenameBaseline,
  chatRename,
  terminalRename
} from './mobile-session-rename-mutations'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { normalizeAgentSessionConversationName } from '../../../../src/shared/agent-session/conversation-naming/agent-session-conversation-name'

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
export function mobileSessionCloseLanding(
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

type TabCloseOptions = {
  expectedTerminal?: SessionTabCloseTerminal
  ignoreMissing?: boolean
  confirmedStop?: boolean
}
type TabClose = (
  tab: MobileSessionTab,
  ids?: readonly string[],
  options?: TabCloseOptions
) => Promise<boolean>

function matchesTarget(tab: MobileSessionTab, live?: MobileSessionTab) {
  if (tab.type === 'agent-session') {
    return live?.type === 'agent-session' && tab.sessionId === live.sessionId
  }
  if (tab.type !== 'terminal') {
    return live?.type === tab.type
  }
  return (
    live?.type === 'terminal' &&
    tab.terminal === live.terminal &&
    ((tab.ptyId == null && !!tab.terminal) || tab.ptyId === live.ptyId) &&
    ((tab.incarnationId == null && !!tab.terminal) || tab.incarnationId === live.incarnationId)
  )
}

function useGuardedTabClose(scope: MobileSessionCloseActionsScope, close: TabClose) {
  const hostUpdate = useHostUpdateToast()
  const gates = useOptionalHostProtocolGates()
  const capability = SESSION_TAB_CLOSE_MATCHING_TERMINAL_RUNTIME_CAPABILITY
  const hostMatches =
    gates?.statusReadable && !gates.statusPending
      ? gates.hostCapabilities.includes(capability)
      : undefined

  function closeTarget(tab: MobileSessionTab, checked = false) {
    if (tab.type !== 'terminal' || hostMatches === false) {
      return undefined
    }
    const { terminal, ptyId, leafId, incarnationId, status } = tab
    // A confirmed split can include an idle pane without a PTY. Never stop a later binding.
    const empty = status === 'pending-handle' && !terminal && !ptyId && !incarnationId
    if (checked && empty && leafId && !wouldStopAgent(tab)) {
      return { emptyLeafId: leafId }
    }
    return (
      terminal ??
      ((checked || hostMatches) && ptyId && parseAppSshPtyId(ptyId)
        ? { dormantSshPtyId: ptyId }
        : undefined)
    )
  }

  const stopTarget = (tab: MobileSessionTab) => closeTarget(tab, true)

  function unavailable(outdated = hostMatches === false) {
    scope.feedback.showToast(outdated ? hostUpdate.message : closeFailureMessage(), 4000)
  }

  const { client } = scope.connection
  const session = useRef(0)
  useLayoutEffect(
    () => () => {
      session.current++
    },
    [client, scope.route.hostId, scope.route.worktreeId]
  )
  async function checkHost(tabs?: MobileSessionTab[]) {
    const active = session.current
    if (!client) {
      return
    }
    const epoch = hostConnectionEpoch(client)
    const reply = await readHostStatusReply(client).catch(() => null)
    if (session.current !== active || epoch !== hostConnectionEpoch(client)) {
      return null
    }
    if (tabs) {
      const live = new Map(scope.tabState.sessionTabsRef.current.map((tab) => [tab.id, tab]))
      if (tabs.some((tab) => !matchesTarget(tab, live.get(tab.id)))) {
        unavailable(false)
        return null
      }
    }
    const status = reply && decodeHostStatusReply(reply)?.status
    return status ? !!status.capabilities?.includes(capability) : undefined
  }

  const handleCloseSessionTab: TabClose = async (tab, ids, options = {}) => {
    let stop = false
    if (client && (tab.type === 'terminal' || tab.type === 'agent-session')) {
      const current = () => scope.tabState.sessionTabsRef.current.find((row) => row.id === tab.id)
      const original = current()
      stop =
        tab.type === 'terminal' &&
        !!original &&
        (options.confirmedStop || wouldStopAgent(tab) || wouldStopAgent(original))
      const probing = stop && hostMatches === undefined
      const supported = probing ? await checkHost() : hostMatches
      const live = probing ? current() : original
      if (!live) {
        return false
      }
      const matches = matchesTarget(tab, live)
      if (!matches || (stop && (!supported || !stopTarget(tab) || !stopTarget(live)))) {
        unavailable(supported === false && (matches || probing))
        return false
      }
    }
    const expectedTerminal = options.expectedTerminal ?? closeTarget(tab, stop)
    return close(tab, ids, { expectedTerminal, ignoreMissing: options.ignoreMissing })
  }
  return { matching: { stopTarget, unavailable, checkHost, hostMatches }, handleCloseSessionTab }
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
  const { setFileDocs, setMarkdownDocs, setDiscardMarkdownTarget } = scope.documents
  const { orphanedMarkdownTabIdsRef } = scope.tabApplication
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
  const { scheduleDelayedAction, showToast } = scope.feedback
  const { unsubscribeTerminal } = scope.subscriptions
  const { subscribeToTerminal } = scope.terminalSubscriber
  const { fetchTerminals } = scope.terminalList
  const { switchSessionTab } = scope.tabSwitching
  const terminalRenameWrite = useHostMutation(terminalRename, { hostId, client })
  const chatRenameWrite = useHostMutation(chatRename, { hostId, client })
  const supportsExpectedChatRename = useOptionalRouteCapability(
    AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY
  )
  function showCloseFailed(error?: RpcFailure['error']) {
    showToast(closeFailureMessage(error), 2400)
  }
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
      await terminalRenameWrite.mutate({ terminal: target.handle, title }, { onPhase })
      setTerminals((prev) => {
        const next = prev.map((terminal) =>
          terminal.handle === target.handle ? { ...terminal, title: title || 'Terminal' } : terminal
        )
        terminalsRef.current = next
        return next
      })
      scheduleDelayedAction(() => void fetchTerminals(), 300)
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

  /** True once the host closed the tab. `closingTogether` names every tab going with this one (a
   *  split's panes), so the landing is outside them. `expectedTerminal` refuses a pane now running
   *  another terminal on hosts that support matching. */
  async function handleCloseSessionTab(
    tab: MobileSessionTab,
    closingTogether: readonly string[] = [tab.id],
    options: TabCloseOptions = {}
  ): Promise<boolean> {
    // An orphaned markdown draft tab no longer exists on the host; confirm discard instead of a doomed close RPC.
    if (tab.type === 'markdown' && orphanedMarkdownTabIdsRef?.current.has(tab.id)) {
      setDiscardMarkdownTarget?.(tab)
      return false
    }
    if (!client) {
      return false
    }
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
      switchSessionTab(landing)
    }
    // A tab that stays open takes you back to it, unless you've moved on since.
    const keepTab = (error?: RpcFailure['error']) => {
      showCloseFailed(error)
      // The latest switch: the one this close captured still thinks the closed tab is open.
      if (landing && activeSessionTabIdRef.current === landing.id) {
        switchSessionTabRef.current?.(tab)
      }
    }
    try {
      const reply = await sessionTabClose.request(client, {
        worktree: `id:${worktreeId}`,
        tabId: tab.id,
        // Why: a tapped tab close is explicit user intent; older hosts strip
        // the unknown field and keep their legacy behavior.
        reason: 'user',
        ...(options.expectedTerminal ? { terminal: options.expectedTerminal } : {})
      })
      if (options.ignoreMissing && !reply.ok && reply.error.message === 'tab_not_found') {
        await fetchSessionTabs()
        if (!sessionTabsRef.current.some((candidate) => candidate.id === tab.id)) {
          return false
        }
      }
      const response = sessionTabClose.interpret(reply)
      if (!response.accepted || response.value.refused) {
        keepTab(reply.ok ? undefined : reply.error)
      } else {
        const chatScope = mobileNativeChatScopeKey(hostId, worktreeId, tab.id)
        if (chatScope && response.value.retirementConfirmed) {
          closeMobileNativeChatTabDraft(chatScope)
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
      keepTab()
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
    ...useGuardedTabClose(scope, handleCloseSessionTab)
  }
}
