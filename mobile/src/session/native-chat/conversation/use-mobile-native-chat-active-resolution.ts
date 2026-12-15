import { useCallback, useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react'
import { encodeNativeChatTranscriptIdentity } from '../../../../../src/shared/native-chat/transcript/messages/native-chat-transcript-retention'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useMobileStructuredSessionHostAgent } from '../agent-session/use-mobile-structured-session-host-execution'
import { resolveMobileNativeChat, type MobileNativeChatTab } from './mobile-native-chat-eligibility'
import {
  useMobileSessionViewMode,
  type MobileSessionViewModeController
} from '../../use-mobile-session-view-mode'
import type { MobileSessionView } from '../../../storage/session-view-preferences'
import { sendSessionViewToHost } from '../../session-view-host-sync'

export function useMobileNativeChatActiveResolution(args: {
  hostId: string
  worktreeId: string
  client: RpcClient | null
  /** Each tab's view as its host stores it. */
  hostViews?: ReadonlyMap<string, MobileSessionView>
  activeSessionTab: MobileNativeChatTab | null
  activeSessionTabId: string | null
  activeHandleRef: MutableRefObject<string | null>
  nativeChatTranscriptIsLocalReadable: boolean
  onSelectTerminalView?: (tabId: string) => void
  connState?: string
  agentSessionHostSupport?: { statusFeed?: boolean } | null
}): {
  sessionViewReady: boolean
  isTabChatView: (tabId: string) => boolean
  setTabView: MobileSessionViewModeController['setTabView']
  toggleTabChatView: (tabId: string) => void
  showNativeChat: boolean
  showNativeChatRef: MutableRefObject<boolean>
  activeChatAgent: string | null
  /** False when only memory names the agent; chat writes stay locked. */
  activeChatAgentConfirmed: boolean
  activeChatAgentRef: MutableRefObject<string | null>
  activeChatSessionId: string | null
  activeChatStructured: boolean
  activeChatResolution: ReturnType<typeof resolveMobileNativeChat>
  nativeChatStatus: MobileNativeChatTab['agentStatus'] | null
  sourceIdentity: string
  streamIdentity: string
} {
  const {
    activeHandleRef,
    activeSessionTab,
    activeSessionTabId,
    client,
    hostId,
    hostViews,
    nativeChatTranscriptIsLocalReadable,
    onSelectTerminalView,
    worktreeId
  } = args
  const onViewChosen = useCallback(
    (tabId: string, view: MobileSessionView) =>
      sendSessionViewToHost(client, worktreeId, tabId, view),
    [client, worktreeId]
  )
  const {
    ready: sessionViewReady,
    isTabChatView,
    setTabView,
    toggleTabChatView
  } = useMobileSessionViewMode({
    hostId,
    worktreeId,
    hostViews,
    onViewChosen,
    onSelectTerminalView
  })
  const tabWantsChat =
    activeSessionTab?.type === 'agent-session' ||
    (activeSessionTabId ? isTabChatView(activeSessionTabId) : false)
  const tabResolution =
    activeSessionTab && activeSessionTabId && tabWantsChat
      ? resolveMobileNativeChat(activeSessionTab, nativeChatTranscriptIsLocalReadable)
      : null
  const activeChatSessionId = tabResolution?.sessionId ?? null
  const activeChatStructured = tabResolution != null && activeSessionTab?.type === 'agent-session'
  const liveStatusAgent = useMobileStructuredSessionHostAgent({
    client,
    sessionId: activeChatStructured ? activeChatSessionId : null,
    enabled:
      activeChatStructured &&
      args.connState === 'connected' &&
      args.agentSessionHostSupport?.statusFeed === true
  })
  const activeChatResolution = useMemo(
    () =>
      tabResolution && liveStatusAgent && liveStatusAgent !== tabResolution.agent
        ? { ...tabResolution, agent: liveStatusAgent }
        : tabResolution,
    [liveStatusAgent, tabResolution]
  )
  const showNativeChat = activeChatResolution != null
  const showNativeChatRef = useRef(showNativeChat)
  const activeChatAgent = activeChatResolution?.agent ?? null
  const activeChatAgentRef = useRef<string | null>(activeChatAgent)

  useLayoutEffect(() => {
    showNativeChatRef.current = showNativeChat
    activeChatAgentRef.current = activeChatAgent
  }, [activeChatAgent, showNativeChat])

  const activeTabStatus = activeSessionTab?.agentStatus
  const nativeChatStatus = activeChatResolution && !activeChatStructured ? activeTabStatus : null
  const routeKey = `${hostId}\0${worktreeId}\0${activeSessionTabId ?? ''}`
  const streamIdentity = `${routeKey}\0${activeChatSessionId ?? ''}\0${activeHandleRef.current ?? ''}`

  return {
    sessionViewReady,
    isTabChatView,
    setTabView,
    toggleTabChatView,
    showNativeChat,
    showNativeChatRef,
    activeChatAgent,
    activeChatAgentConfirmed: activeChatResolution?.agentConfirmed !== false,
    activeChatAgentRef,
    activeChatSessionId,
    activeChatStructured,
    activeChatResolution,
    nativeChatStatus,
    sourceIdentity: encodeNativeChatTranscriptIdentity([hostId, worktreeId]),
    streamIdentity
  }
}
