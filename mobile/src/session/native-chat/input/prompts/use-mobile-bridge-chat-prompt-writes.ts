import type { MutableRefObject } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileNativeChatPermissionSend } from './mobile-native-chat-permission-send'
import { useMobileNativeChatAnswerSend } from './use-mobile-native-chat-answer-send'
import { useMobileNativeChatCancelAsk } from './use-mobile-native-chat-cancel-ask'
import { useMobileNativeChatStop } from '../../composer/delivery/use-mobile-native-chat-stop'
import type { MobileNativeChatAnswerSend } from './use-mobile-native-chat-answer-send'

// Share the bridge write gate and cancel pending answer groups before interrupting; structured prompts use RPC instead.
export function useMobileBridgeChatPromptWrites(args: {
  client: RpcClient | null
  enabled: boolean
  sendsWhole: boolean
  handleRef: MutableRefObject<string | null>
  deviceTokenRef: MutableRefObject<string | null>
  agentRef: MutableRefObject<string | null>
  /** Changes on chat session swap; cancels pending writes when it does. */
  sessionId: string | null
  streamIdentity: string
  onSendError: (message: string) => void
}): {
  answerAsk: MobileNativeChatAnswerSend['answerAsk']
  cancelAsk: () => Promise<boolean>
  respondPermission: (send: string, requireStartupDialog?: string) => Promise<boolean>
  stop: () => Promise<boolean>
} {
  const { client, enabled, handleRef, deviceTokenRef, streamIdentity, onSendError } = args
  const { answerAsk, cancelPending } = useMobileNativeChatAnswerSend({
    client,
    enabled,
    sendsWhole: args.sendsWhole,
    handleRef,
    deviceTokenRef,
    agentRef: args.agentRef,
    sessionId: args.sessionId,
    streamIdentity,
    onSendError
  })
  const cancelAsk = useMobileNativeChatCancelAsk({
    client,
    enabled,
    handleRef,
    deviceTokenRef,
    agentRef: args.agentRef,
    cancelPending,
    onSendError
  })
  const respondPermission = useMobileNativeChatPermissionSend({
    client,
    enabled,
    handleRef,
    deviceTokenRef,
    onSendError
  })
  const stop = useMobileNativeChatStop({
    client,
    enabled,
    handleRef,
    deviceTokenRef,
    agentRef: args.agentRef,
    streamIdentity,
    cancelPending,
    onSendError
  })
  return { answerAsk, cancelAsk, respondPermission, stop }
}
