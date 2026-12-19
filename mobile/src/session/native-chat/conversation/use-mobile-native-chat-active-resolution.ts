import { HERMES_TRANSCRIPT_RUNTIME_CAPABILITY } from '../../../../../src/shared/native-chat/native-chat-hermes-capability'
import { useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react'
import { encodeNativeChatTranscriptIdentity } from '../../../../../src/shared/native-chat/transcript/messages/native-chat-transcript-retention'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useMobileStructuredSessionHostAgent } from '../agent-session/use-mobile-structured-session-host-execution'
import { resolveMobileNativeChat, type MobileNativeChatTab } from './mobile-native-chat-eligibility'
import {
  useMobileSessionViewMode,
  type MobileSessionViewModeController
} from '../../use-mobile-session-view-mode'

export function useMobileNativeChatActiveResolution(args: {
  hostId: string
  worktreeId: string
  activeSessionTab: MobileNativeChatTab | null
  activeSessionTabId: string | null
  activeHandleRef: MutableRefObject<string | null>
  hostCapabilities?: readonly string[] | null
  nativeChatTranscriptIsLocalReadable: boolean
  onSelectTerminalView?: (tabId: string) => void
  client?: RpcClient | null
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
    hostId,
    nativeChatTranscriptIsLocalReadable,
    onSelectTerminalView,
    worktreeId
  } = args
  const {
    ready: sessionViewReady,
    isTabChatView,
    setTabView,
    toggleTabChatView
  } = useMobileSessionViewMode({ hostId, worktreeId, onSelectTerminalView })
  const tabWantsChat =
    activeSessionTab?.type === 'agent-session' ||
    (activeSessionTabId ? isTabChatView(activeSessionTabId) : false)
  const tabResolution =
    activeSessionTab && activeSessionTabId && tabWantsChat
      ? resolveMobileNativeChat(
          activeSessionTab,
          nativeChatTranscriptIsLocalReadable,
          args.hostCapabilities?.includes(HERMES_TRANSCRIPT_RUNTIME_CAPABILITY) === true
        )
      : null
  const activeChatSessionId = tabResolution?.sessionId ?? null
  const activeChatStructured = tabResolution != null && activeSessionTab?.type === 'agent-session'
  const liveStatusAgent = useMobileStructuredSessionHostAgent({
    client: args.client ?? null,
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
