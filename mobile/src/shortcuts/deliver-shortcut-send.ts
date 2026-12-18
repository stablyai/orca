import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { createStructuredAgentSessionOperationId } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { openBotHomeChat } from '../bots/host-bots-read'
import { readHostStatusReply } from '../query/host-status-query'
import { sendMobileStructuredAgentSessionMessage } from '../session/native-chat/agent-session/mobile-structured-agent-session-send'
import { readProbedHostCapabilities } from '../transport/connection/host-status-probe-operations'
import type { ShortcutSend } from './pending-shortcut-sends'

const DELIVERY_TIMEOUT_MS = 20_000

/** Sends the message to the bot's Home Chat from the app itself: the chat's page is the computer's
 *  web document, which can't see the phone's queue. False leaves it queued to try again. */
export async function deliverShortcutSend(client: RpcClient, send: ShortcutSend): Promise<boolean> {
  const deadline = Date.now() + DELIVERY_TIMEOUT_MS
  const options = { timeoutMs: DELIVERY_TIMEOUT_MS, budgetSpansConnect: true }
  try {
    const opened = await openBotHomeChat(client, send.bot.botId, options)
    if ('refusal' in opened) {
      return false
    }
    const capabilities = readProbedHostCapabilities(await readHostStatusReply(client, options))
    const outcome = await sendMobileStructuredAgentSessionMessage({
      client,
      sessionId: opened.sessionId,
      expectedRuntimeFence: null,
      text: send.text,
      attachments: [],
      ...(capabilities?.includes(AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY)
        ? { delivery: 'queue-if-active' as const }
        : {}),
      deadline,
      // The same id on every try, so a retry after a lost answer never sends twice.
      clientMessageId: createStructuredAgentSessionOperationId(() => send.id, send.createdAt),
      onError: (error) => console.warn('[shortcuts] message not sent', error)
    })
    return outcome === 'accepted' || outcome === 'queued'
  } catch (error) {
    console.warn('[shortcuts] message not sent', error)
    return false
  }
}
