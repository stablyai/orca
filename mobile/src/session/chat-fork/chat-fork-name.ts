import {
  AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH,
  normalizeAgentSessionConversationName
} from '../../../../src/shared/agent-session/conversation-naming/agent-session-conversation-name'
import { ellipsizeCodeUnits } from '../../../../src/shared/text/surrogate-safe-text-slice'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { defineRpcOperation, runRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { sessionWriteUnreadReplySchema } from '../../transport/rpc/rpc-uninterpreted-reply-schemas'
import type { useMobileTranslation } from '../../i18n/use-mobile-translation'

const renameChat = defineRpcOperation({
  name: 'agentSession.rename-fork',
  method: 'agentSession.rename',
  acceptance: 'success-result-or-skip',
  barrier: 'on-settle',
  read: rpcResultVariant('fork-renamed', sessionWriteUnreadReplySchema)
})

/** The Fork sheet's default name: this chat's name, marked as its fork, within the hosts' name limit. */
export function defaultChatForkName(
  t: ReturnType<typeof useMobileTranslation>,
  sourceName: string
): string {
  const named = (name: string): string =>
    t('chat.fork.sheet.nameDefault', '{{name}} (Fork)', { name })
  const full = named(sourceName)
  const overflow = full.length - AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH
  if (overflow <= 0) {
    return full
  }
  // Shorten the source title, not the marker; the ellipsis takes one more unit.
  return named(ellipsizeCodeUnits(sourceName, Math.max(sourceName.length - overflow - 1, 0)))
}

/** Saves the name picked for a new chat fork as its own name; a host too old to store names keeps
 *  the fork's default one. */
export function nameMobileForkedChat(
  client: RpcClient,
  result: { kind: string; sessionId?: string },
  name: string | undefined
): void {
  const normalized = normalizeAgentSessionConversationName(name)
  if (result.kind !== 'created' || !result.sessionId || !normalized) {
    return
  }
  void runRpcOperation(client, renameChat, { sessionId: result.sessionId, name: normalized }).catch(
    () => {
      // The fork is open either way; it keeps the name its host gave it.
    }
  )
}
