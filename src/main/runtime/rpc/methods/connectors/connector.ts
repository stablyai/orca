/** connector.* conversation handlers act on this host's seam, regardless of caller. */

import {
  cloudConversation,
  CONNECTOR_REPLIES_OUTBOX_FEATURE
} from '../../../../../shared/connectors/connector-cloud-contract'
import { botReplyRefusal } from '../../../../external-conversations/external-conversation-bots'
import {
  ConnectorReply,
  ConnectorWakeReplyPlace,
  CONNECTOR_REPLY_HTML_PAGE_AS_FILE
} from '../../../../../shared/rpc-contract/connectors/connector-params'
import type { ExternalConversationSeam } from '../../../../external-conversations/external-conversation-seam'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { defineMethod, InvalidArgumentError } from '../../core'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'
import { readBotTurnOrigin } from '../orchestration/messaging/bot-turn-origin'
import { wakeReplyPlace } from '../../../../bots/bot-wake-reply-place'
import { botTurnFor } from '../../../../bots/bot-turn-for'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { CONNECTOR_ACT_METHOD } from '../connector-act'
import { connectorPostAttempts } from '../../../../external-conversations/connector-post-attempts'
import {
  connectorAcknowledgement,
  observeSlackAction
} from '../../../../external-conversations/connector-acknowledgement'
import { CONNECTOR_REACT_METHOD } from '../connector-react'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { CONNECTOR_LEAVE_THREAD_METHOD } from '../connector-leave-thread'
import { splitSlackHtmlReply } from '../../../../../shared/connectors/slack-html-reply'
import { connectorReviewText } from '../../../../../shared/connector-review-text'
import type { ReplyTarget } from '../../../../external-conversations/external-conversation-types'
import { parseTelegramConversationExternalId } from '../../../../telegram/telegram-addressing'
import type { ConnectorCloudFeature } from '../../../../../shared/connector-cloud-features'
import { botOfSession } from '../../../../bots/bot-session-tabs'
import { botSessionAgent } from '../../../../bots/bot-preamble'
import { botBackgroundCompletionStartsTurn } from '../../../../bots/bot-background-completion-wakeup'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { requireStructuredHost } from '../../../../bots/bot-chat-session'

export function requireSeam(
  runtime: Pick<OrcaRuntimeService, 'getExternalConversationSeam'>
): ExternalConversationSeam {
  const seam = runtime.getExternalConversationSeam()
  if (!seam) {
    throw new Error('connectors_disabled')
  }
  return seam
}

export const CONNECTOR_METHODS = [
  // `orca bot reply`: the calling pane names its conversation and turn.
  defineMethod({
    name: 'connector.reply',
    permission: 'workspace',
    share: 'not-shared',
    params: ConnectorReply,
    handler: async (params, context) => {
      const { replyId, text, review } = params
      const paneKey = 'paneKey' in params ? params.paneKey : chatPaneKey(params.sessionId)
      const target = requireSeam(context.runtime).replyTarget(paneKey)
      if (!target) {
        throw new Error('not_a_cloud_conversation')
      }
      // A bot posts only into the conversation its chat is bound to, as that bot.
      const botRefusal = botReplyRefusal(
        target,
        context.runtime.bots.enabled() ? context.runtime.bots.list() : []
      )
      if (botRefusal) {
        throw new Error(botRefusal)
      }
      if (target.key.source === 'telegram') {
        return replyInTelegram(
          context.runtime,
          paneKey,
          replyId,
          review ? connectorReviewText(text, review) : text,
          target
        )
      }
      const conversation = cloudConversation(target.key)
      if (!conversation) {
        throw new Error('not_a_cloud_conversation')
      }
      if (target.turnId === null) {
        throw new Error('no_current_turn')
      }
      const cloud = context.runtime.getConnectorCloud()
      const acknowledge =
        cloud && 'sessionId' in params
          ? connectorAcknowledgement(params.sessionId, target)
          : undefined
      const turnFor =
        'sessionId' in params
          ? await botTurnFor(context.runtime, params.sessionId, {
              verifiedSessionId: sessionCallerOf(context.orchestrationCaller)?.sessionId
            })
          : // A terminal pane's reply names no chat whose turn Orca can read.
            'someone_else'
      // Slack shows a whole page as an .html file; a caller that asked resends it with the page attached.
      const features = cloud?.cloudFeatures()
      if (
        params.pagesAsFiles &&
        conversation.source === 'slack' &&
        'sessionId' in params &&
        context.runtime.bots.enabled() &&
        (['actions', 'files.direct', 'reply.files'] satisfies ConnectorCloudFeature[]).every(
          (feature) => features?.has(feature)
        ) &&
        botOfSession(context.runtime.bots, params.sessionId) &&
        splitSlackHtmlReply(text) !== null
      ) {
        throw new Error(CONNECTOR_REPLY_HTML_PAGE_AS_FILE)
      }
      // Under replies.outbox a reply naming its turn's request takes that request's answer key.
      const keyed =
        target.answerDeliveryId &&
        cloud?.cloudFeatures()?.has(CONNECTOR_REPLIES_OUTBOX_FEATURE) === true
          ? { answerDeliveryId: target.answerDeliveryId }
          : {}
      const refused = connectorPostAttempts.attempted(paneKey, replyId, target.key.externalId)
      const refusedAcknowledgement = await acknowledge?.()
      let observed: ReturnType<typeof observeSlackAction> | undefined
      const sent = await cloud?.reply(
        {
          replyId,
          conversation,
          turnId: target.turnId,
          text,
          turnFor,
          ...(review ? { review } : {}),
          ...keyed
        },
        undefined,
        refusedAcknowledgement
          ? (transport) => (observed = observeSlackAction(transport)).transport
          : undefined
      )
      // Never sent, or refused outright: nothing reached the thread. A lost answer may have posted.
      const certain =
        !sent ||
        (!sent.ok && sent.status !== null && sent.status < 500 && sent.error !== 'post_uncertain')
      if (certain) {
        refused()
      }
      // A stopped client's reply never left; only a request that may have reached Slack keeps it.
      if (!observed?.uncertain() && (certain || (observed && !observed.delivered()))) {
        await refusedAcknowledgement?.()
      }
      if (!sent) {
        throw new Error('connector_not_connected')
      }
      if (!sent.ok) {
        throw new Error(
          sent.error === 'not_this_hosts_thread' ? 'not_this_hosts_thread' : 'connector_unavailable'
        )
      }
      return { ...sent.value, place: target.place }
    }
  }),
  // `orca orchestration worker-start`: the thread a later turn of its own may tell, if it wants to.
  defineMethod({
    name: 'connector.wakeReplyPlace',
    permission: 'workspace',
    share: 'not-shared',
    params: ConnectorWakeReplyPlace,
    handler: async ({ sessionId }, context) => {
      const { runtime } = context
      const bot = runtime.bots.enabled() ? botOfSession(runtime.bots, sessionId) : null
      // Only the chat itself names where its own turn started.
      if (!bot || sessionCallerOf(context.orchestrationCaller)?.sessionId !== sessionId) {
        return { place: null }
      }
      const seam = runtime.getExternalConversationSeam()
      const target = seam?.replyTarget(chatPaneKey(sessionId)) ?? null
      // The note explains a later turn of its own, so an agent not known to start one gets none.
      const provider =
        getStructuredAgentSessionHost()?.deps?.store.getConversation(sessionId)?.provider
      if (!botBackgroundCompletionStartsTurn(botSessionAgent(bot.agent, provider))) {
        return { place: null }
      }
      const answered = (conversation: { source: string; externalId: string }) =>
        runningTurnAnswersConversation(runtime, sessionId, conversation).catch(() => false)
      const placed = await wakeReplyPlace(bot.id, target, answered, () =>
        readBotTurnOrigin(runtime, runtime.getOrchestrationDb(), sessionId).catch(() => null)
      )
      return placed ?? { place: null }
    }
  }),
  CONNECTOR_ACT_METHOD,
  CONNECTOR_REACT_METHOD,
  CONNECTOR_LEAVE_THREAD_METHOD
]

type TelegramReplyOutcome =
  | { status: 'posted'; place: string }
  | { status: 'uncertain' | 'refused' | 'not_connected' | 'empty' }

const telegramRepliesInFlight = new Map<string, Promise<TelegramReplyOutcome>>()
const telegramRepliesSettled = new BoundedMap<string, TelegramReplyOutcome>({ maxEntries: 1_000 })

/** Telegram is a local connector: the host's own bridge posts, as scheduled replies do. */
async function replyInTelegram(
  runtime: OrcaRuntimeService,
  paneKey: string,
  replyId: string,
  text: string,
  target: ReplyTarget
): Promise<{ status: 'posted'; place: string }> {
  if (target.turnId === null) {
    throw new Error('no_current_turn')
  }
  const telegram = runtime.telegramHost
  const address = parseTelegramConversationExternalId(target.key.externalId)
  const credential = address && telegram?.getCredential(address.telegramBotId)
  if (!telegram || !credential) {
    throw new Error('connector_not_connected')
  }
  if (credential.botId !== target.bot?.botId) {
    throw new Error('not_this_bots_conversation')
  }
  const externalId = target.key.externalId
  const key = JSON.stringify([externalId, replyId])
  let outcome = telegramRepliesSettled.get(key)
  if (!outcome) {
    let delivery = telegramRepliesInFlight.get(key)
    if (!delivery) {
      delivery = Promise.resolve()
        .then(async (): Promise<TelegramReplyOutcome> => {
          const refused = connectorPostAttempts.attempted(paneKey, replyId, externalId)
          const sent = await telegram.deliverScheduledReply(externalId, text).catch(() => {
            console.warn('[telegram] bot reply delivery failed')
            return 'uncertain' as const
          })
          if (typeof sent === 'number') {
            if (sent > 0) {
              return { status: 'posted', place: target.place }
            }
            refused()
            return { status: 'empty' }
          }
          if (sent !== 'uncertain') {
            refused()
          }
          return { status: sent }
        })
        .then((result) => {
          if (result.status === 'posted' || result.status === 'uncertain') {
            telegramRepliesSettled.set(key, result)
          }
          return result
        })
        .finally(() => telegramRepliesInFlight.delete(key))
      telegramRepliesInFlight.set(key, delivery)
    }
    outcome = await delivery
  }
  switch (outcome.status) {
    case 'posted':
      return outcome
    case 'not_connected':
      throw new Error('connector_not_connected')
    case 'empty':
      throw new InvalidArgumentError(
        'Nothing was posted: the reply rendered as an empty Telegram message.'
      )
    case 'refused':
    case 'uncertain':
      throw new Error('connector_unavailable')
  }
}

/** Whether the chat's running turn answered a message of `conversation`, checked on the journal
 *  reader (opener first, stopping at the first matching steer); false when no turn runs. */
async function runningTurnAnswersConversation(
  runtime: OrcaRuntimeService,
  sessionId: string,
  conversation: { source: string; externalId: string }
): Promise<boolean> {
  const host = await requireStructuredHost(runtime)
  const turn = host.publishedWork(sessionId)?.activeTurn
  if (!turn) {
    return false
  }
  const reads = await host.journalReads(sessionId)
  return reads.turnAnswersConversation(turn.turnId, conversation)
}
