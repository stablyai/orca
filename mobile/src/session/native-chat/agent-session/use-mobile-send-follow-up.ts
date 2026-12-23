import type { NativeChatSendFollowUp } from '../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useMobileRegisteredAgent } from './use-mobile-registered-agent'

/** The composer's follow-up choice, offering interrupt where the host's agent declares it. */
export function useMobileSendFollowUp(
  client: RpcClient | null,
  online: boolean,
  agent: string | null,
  followUp: NativeChatSendFollowUp | null | undefined
): NativeChatSendFollowUp | null {
  const registered = useMobileRegisteredAgent(client, online, agent)
  if (!followUp) {
    return null
  }
  return registered?.capabilities.interruptSteers === true
    ? { ...followUp, offersInterrupt: true }
    : followUp
}
