import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionComposerOptions } from '#shared/agent-session/view/structured-agent-session-composer'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { MobileNativeChatSendOutcome } from '../delivery/mobile-native-chat-send'
import type { MobileNativeChatSendErrorReporter } from '../delivery/use-mobile-native-chat-send-error'
import type { MobileStructuredSendsOut } from '../delivery/use-mobile-structured-stop-offer'
import {
  hasClearableBotHomeConversation,
  runSingleFlightMobileBotHomeClear,
  type MobileBotHomeClearHolds
} from './mobile-bot-home-clear'
import { createMobileStructuredCommandDispatcher } from './mobile-structured-composer-command'

export type MobileStructuredClearControl = {
  ready: boolean
  supportsClear: boolean
  hasConversation: boolean
  inFlight: boolean
  clearing: boolean
  holds: MobileBotHomeClearHolds
  clear: () => Promise<MobileNativeChatSendOutcome>
}

export function useMobileStructuredConversationClear(args: {
  agent: string | null
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  ready: boolean
  state: StructuredAgentSessionState
  stateRef: { readonly current: StructuredAgentSessionState }
  queueSendsNext: boolean
  commandsWait: boolean
  commandPending: { current: boolean }
  onClearSent: () => () => void
  sendsOut: MobileStructuredSendsOut
  isSending: boolean
  working: boolean
  promptPending: boolean
  backgroundTasksRunning: boolean
  clearing: boolean
  controller: Pick<
    StructuredAgentSessionComposerOptions,
    | 'snapshot'
    | 'setOption'
    | 'invokeAction'
    | 'conversationCommands'
    | 'compactInstructions'
    | 'changeThreadGoal'
    | 'openMcpPanel'
  >
  sessionCommands?: readonly AgentSessionSlashCommand[]
  admitsSend: () => boolean
  onSendError: MobileNativeChatSendErrorReporter
  onBeforeClear?: () => void
}): MobileStructuredClearControl {
  const hostUpdate = useHostUpdateToast().message
  const { client: originClient, sessionId: originSessionId } = args
  const inFlightRef = useRef(false)
  const [clearingSessionId, setClearingSessionId] = useState<string | null>(null)
  const argsRef = useRef(args)
  useLayoutEffect(() => {
    argsRef.current = args
  })

  const clear = useCallback(async (): Promise<MobileNativeChatSendOutcome> => {
    const a = argsRef.current
    if (a.client !== originClient || a.sessionId !== originSessionId) {
      return 'rejected'
    }
    a.onBeforeClear?.()
    const currentSessionId = a.sessionId
    const client = a.client
    const dispatchCommand =
      client && currentSessionId
        ? createMobileStructuredCommandDispatcher({
            client,
            sessionId: currentSessionId,
            stateRef: a.stateRef,
            queueSendsNext: a.queueSendsNext,
            commandsWait: a.commandsWait,
            commandPending: a.commandPending,
            sendsOut: a.sendsOut,
            controller: {
              agent: a.agent ?? undefined,
              ...a.controller,
              sessionCommands: a.sessionCommands
            },
            agentName: a.agent ? mobileTuiAgentLabel(a.agent) : undefined,
            onError: a.onSendError,
            onClearSent: a.onClearSent,
            hostUpdate
          })
        : async () => null
    return runSingleFlightMobileBotHomeClear({
      client,
      sessionId: currentSessionId,
      enabled: a.enabled,
      fence: a.stateRef.current.fence,
      inFlightRef,
      onInFlightChange: (active) => {
        setClearingSessionId(active ? currentSessionId : null)
      },
      admitsSend: a.admitsSend,
      onError: a.onSendError,
      dispatchCommand
    })
  }, [hostUpdate, originClient, originSessionId])

  const supportsClear = args.controller.conversationCommands?.includes('clear') === true
  const hasConversation = useMemo(
    () =>
      hasClearableBotHomeConversation(
        args.state.items,
        args.state.submissions,
        args.state.hasOlder
      ),
    [args.state.items, args.state.submissions, args.state.hasOlder]
  )
  const inFlight = originSessionId !== null && clearingSessionId === originSessionId

  return useMemo(
    () => ({
      ready: args.ready,
      supportsClear,
      hasConversation,
      inFlight,
      clearing: args.clearing,
      holds: {
        working: args.working,
        prompt: args.promptPending,
        backgroundTasksRunning: args.backgroundTasksRunning,
        sending: args.isSending
      },
      clear
    }),
    [
      args.ready,
      supportsClear,
      hasConversation,
      inFlight,
      args.clearing,
      args.working,
      args.promptPending,
      args.backgroundTasksRunning,
      args.isSending,
      clear
    ]
  )
}
