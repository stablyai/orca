import * as z from 'zod'
import type { BotChatTreeChat } from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

const botChatPin = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.chats.pin',
    method: 'bots.chats.pin',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-chat-pinned', z.looseObject({ pinned: z.boolean() }))
  })
)

/** Pins or unpins a chat for this phone's person on the bot's host, then re-reads the list. */
export function useMobileBotChatPin(
  client: RpcClient | null,
  botId: string,
  refresh: () => void,
  showToast: (message: string) => void
): ((chat: BotChatTreeChat) => void) | undefined {
  const t = useMobileTranslation()
  if (!client) {
    return undefined
  }
  return ({ chatId, pinned }) =>
    void botChatPin
      .request(client, { botId, chatId, pinned: !pinned })
      .then(botChatPin.interpret)
      .then(refresh)
      .catch(() => showToast(t('bots.chats.pinFailed', "Couldn't change the pin")))
}
