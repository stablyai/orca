/** connector.* conversation handlers act on this host's seam, regardless of caller. */

import {
  cloudConversation,
  CONNECTOR_REPLIES_OUTBOX_FEATURE
} from '../../../../../shared/connectors/connector-cloud-contract'
import { slackReplyBody } from '../../../../connector-cloud/connector-slack-text'
import { botReplyRefusal } from '../../../../external-conversations/external-conversation-bots'
import {
  ConnectorPostOwner,
  ConnectorReply,
  ConnectorWakeReplyPlace,
  CONNECTOR_REPLY_CLOUD_FILES,
  CONNECTOR_REPLY_HTML_PAGE_AS_FILE
} from '../../../../../shared/rpc-contract/connectors/connector-params'
import type { ReplyTarget } from '../../../../external-conversations/external-conversation-types'
import type { ExternalConversationSeam } from '../../../../external-conversations/external-conversation-seam'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RuntimeBotsPart } from '../../../agent-session/runtime-bots-part'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { readBotTurnOrigin } from '../orchestration/messaging/bot-turn-origin'
import { wakeReplyPlace } from '../../../../bots/connectors/bot-wake-reply-place'
import { noteSentFiles, sendingFile } from '../../../../bots/connectors/bot-note-sent-files'
import { startedWorkIsFor } from '../../../../bots/turns/bot-read-for'
import { runtimeChatHost } from '../../../../external-conversations/external-conversation-chat'
import { noteLarkWork } from '../../../../lark/lark-own-answers'
import { botTurnFor } from '../../../../bots/turns/bot-turn-for'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { CONNECTOR_ACT_METHOD } from './connector-act'
import { connectorPostAttempts } from '../../../../external-conversations/connector-post-attempts'
import {
  connectorAcknowledgement,
  observeSlackAction
} from '../../../../external-conversations/connector-acknowledgement'
import { CONNECTOR_REACT_METHOD } from './connector-react'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { CONNECTOR_LEAVE_THREAD_METHOD } from './connector-leave-thread'
import { splitSlackHtmlReply } from '../../../../../shared/connectors/slack-html-reply'
import type { ConnectorCloudFeature } from '../../../../../shared/connector-cloud-features'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import { botSessionAgent } from '../../../../bots/turns/bot-preamble'
import { botBackgroundCompletionStartsTurn } from '../../../../bots/runs/bot-background-completion-wakeup'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { requireStructuredHost } from '../../../../bots/chats/bot-chat-session'
import {
  localReplyAccount,
  queueLocalReply
} from '../../../../external-conversations/local-connector-replies'
import { wakeReplyDrainers } from '../../../../external-conversations/connector-replies-filled'
import { postToOwner } from '../../../../local-connectors/post-to-owner'
import { sendLocalFiles } from '../../../../local-connectors/outbound-files'
import { namedOrCallerBot } from '../bots/access/caller-bot'
import { localTextOnlyRefusal } from './connector-act-error'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { ConnectorReplyAnswer } from '#shared/rpc-contract/connectors/connector-rpc-results'

export function requireSeam(runtime: {
  parts: { bots: Pick<RuntimeBotsPart, 'getExternalConversationSeam'> }
}): ExternalConversationSeam {
  const seam = runtime.parts.bots.getExternalConversationSeam()
  if (!seam) {
    throw new Error('connectors_disabled')
  }
  return seam
}

export const CONNECTOR_METHODS = [
  // `orca bot reply`: the calling pane names its cloud conversation and turn; Orca Cloud posts it.
  defineMethod({
    name: 'connector.reply',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ConnectorReply,
    handler: async (params, context): Promise<RpcResultByMethod['connector.reply']> => {
      const requestedAt = Date.now()
      const { replyId, text, review, files } = params
      const paneKey = 'paneKey' in params ? params.paneKey : chatPaneKey(params.sessionId)
      const target = requireSeam(context.runtime).replyTarget(paneKey)
      if (!target) {
        throw new Error('not_a_cloud_conversation')
      }
      const conversation = cloudConversation(target.key)
      // Cloud file replies go straight to connector.act (even in a bot's Chat), matching prior CLI routing.
      if (conversation && files?.length) {
        throw new Error(CONNECTOR_REPLY_CLOUD_FILES)
      }
      // A bot posts only into the conversation its chat is bound to, as that bot.
      const botRefusal = botReplyRefusal(
        target,
        context.runtime.parts.bots.records.enabled()
          ? context.runtime.parts.bots.records.list()
          : []
      )
      if (botRefusal) {
        throw new Error(botRefusal)
      }
      if (!conversation && !localReplyAccount(target.key)) {
        throw new Error('not_a_cloud_conversation')
      }
      if (target.turnId === null) {
        throw new Error('no_current_turn')
      }
      if (!conversation) {
        // Line notes need a pull request. The connector's own drainer posts the words, in order
        // with the turn's final message.
        if (review) {
          throw localTextOnlyRefusal(target.key.source)
        }
        if (target.key.source === 'lark') {
          const { sessionId } = target
          const chats = runtimeChatHost(context.runtime)
          const running = () =>
            sessionId && chats.current()?.publishedWork(sessionId)?.activeTurn?.turnId
          const before = running()
          const people = await startedWorkIsFor(context.runtime, sessionId, true)
          noteLarkWork(
            target.key.externalId,
            target.turnId,
            sessionId && running() === before
              ? requireSeam(context.runtime).turnAnswerDeliveryId(chats, sessionId, people ?? [])
              : undefined
          )
        }
        const journal = getStructuredAgentSessionHost()?.deps.store.connectorReplies()
        if (files?.length) {
          const sending = await Promise.all(files.map(({ path }) => sendingFile(path)))
          const own = sessionCallerOf(context.orchestrationCaller)?.sessionId
          return sendLocalFiles({
            runtime: context.runtime,
            journal,
            paneKey,
            replyId,
            target: { ...target, turnId: target.turnId },
            text,
            files,
            onSent: async (count) => {
              if (own && 'sessionId' in params && own === params.sessionId) {
                await noteSentFiles(own, { id: replyId, text, files: sending.slice(0, count) })
              }
            }
          })
        }
        await queueLocalReply(journal, {
          paneKey,
          replyId,
          key: target.key,
          text: text!,
          turnId: target.turnId
        })
        wakeReplyDrainers(context.runtime)
        return { status: 'queued' as const, place: target.place, local: true as const }
      }
      if (!text) {
        throw new InvalidArgumentError('Missing text')
      }
      const cloud = context.runtime.parts.bots.getConnectorCloud()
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
        context.runtime.parts.bots.records.enabled() &&
        (['actions', 'files.direct', 'reply.files'] satisfies ConnectorCloudFeature[]).every(
          (feature) => features?.has(feature)
        ) &&
        botOfSession(context.runtime.parts.bots.records, params.sessionId) &&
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
      const capture = await prepareItemReceipt(
        context,
        params,
        target,
        conversation,
        text,
        requestedAt
      )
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
      if (sent.value.status === 'posted' && capture) {
        try {
          await capture(sent.value.messageId)
        } catch {
          console.warn('[bots] Could not record a posted Item reply')
        }
      }
      return { ...sent.value, place: target.place } satisfies AddedReplyField<
        ConnectorReplyAnswer,
        'place'
      >
    }
  }),
  // `orca orchestration worker-start`: the thread a later turn of its own may tell, if it wants to.
  defineMethod({
    name: 'connector.wakeReplyPlace',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ConnectorWakeReplyPlace,
    handler: async (
      { sessionId },
      context
    ): Promise<RpcResultByMethod['connector.wakeReplyPlace']> => {
      const { runtime } = context
      const bot = runtime.parts.bots.records.enabled()
        ? botOfSession(runtime.parts.bots.records, sessionId)
        : null
      // Only the chat itself names where its own turn started.
      if (!bot || sessionCallerOf(context.orchestrationCaller)?.sessionId !== sessionId) {
        return { place: null }
      }
      const seam = runtime.parts.bots.getExternalConversationSeam()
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
        readBotTurnOrigin(
          runtime,
          runtime.parts.orchestration.getOrchestrationDb(),
          sessionId
        ).catch(() => null)
      )
      return placed ?? { place: null }
    }
  }),
  // `orca bot post --to owner`: proactive post to the bot's paired owner DM on a desktop connector.
  defineMethod({
    name: 'connector.postOwner',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ConnectorPostOwner,
    handler: async (params, context): Promise<RpcResultByMethod['connector.postOwner']> => {
      const { bot, caller } = namedOrCallerBot(params, context)
      const posted = await postToOwner(context.runtime, {
        botId: bot.id,
        postId: params.postId,
        text: params.text,
        sessionId: caller
      })
      if (!posted.ok) {
        if (posted.reason === 'reply_not_saved') {
          throw new Error('reply_not_saved')
        }
        throw new InvalidArgumentError(posted.message)
      }
      return { status: 'queued' as const, source: posted.target.source, place: posted.target.label }
    }
  }),
  CONNECTOR_ACT_METHOD,
  CONNECTOR_REACT_METHOD,
  CONNECTOR_LEAVE_THREAD_METHOD
]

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

async function prepareItemReceipt(
  context: RpcContext,
  params: { sessionId?: string; replyId: string; review?: unknown },
  target: ReplyTarget,
  conversation: NonNullable<ReturnType<typeof cloudConversation>>,
  text: string,
  requestedAt: number
) {
  const { replyId, review } = params
  return !review &&
    conversation.source === 'slack' &&
    target.bot?.kind === 'bot' &&
    params.sessionId &&
    sessionCallerOf(context.orchestrationCaller)?.sessionId === params.sessionId
    ? await context.runtime.parts.bots.botItems?.reminders
        ?.capture(
          params.sessionId,
          target.bot.botId,
          target.key.externalId,
          replyId,
          slackReplyBody({ conversation, text }).text,
          requestedAt
        )
        .catch(() => undefined)
    : undefined
}
