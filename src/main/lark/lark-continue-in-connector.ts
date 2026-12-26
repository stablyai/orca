// Feishu / Lark adapter for pushing a native Bot chat into the paired owner DM as a topic thread.
import { randomUUID } from 'node:crypto'
import { errorMessage } from '../../shared/errors/error-message'
import {
  ContinueInConnectorError,
  type ContinueInConnectorAdapter,
  type ContinueInConnectorAnchor
} from '../local-connectors/continue-in-connector-contract'
import {
  formatAnchorCardMarkdown,
  formatAnchorThreadOpeningMarkdown,
  type NativeChatSummary
} from '../local-connectors/continue-in-connector-summary'
import { buildAnswerCard } from './lark-cards'
import {
  holdPendingLarkContinuation,
  resolveConnectedLarkOwner,
  resolveLarkHost
} from './lark-continue-owner'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { makeCard } from './lark-progress-cards'
import type { LarkRestClient } from './lark-rest-client'

function buildLarkAnchorCard(botName: string, summary: NativeChatSummary) {
  return makeCard(
    [{ tag: 'markdown', content: formatAnchorCardMarkdown(botName, summary) }],
    { title: { tag: 'plain_text', content: 'Continue from Orca' }, template: 'blue' },
    summary.title
  )
}

async function recallAnchorOrReport(
  client: Pick<LarkRestClient, 'deleteMessage'>,
  rootMessageId: string
): Promise<{ recalled: true } | { recalled: false; recallError: string }> {
  try {
    await client.deleteMessage(rootMessageId)
    return { recalled: true }
  } catch (error) {
    return { recalled: false, recallError: errorMessage(error) }
  }
}

export const larkContinueInConnectorAdapter: ContinueInConnectorAdapter = {
  channel: 'lark',
  label: 'Feishu / Lark',

  async checkAvailable(bot, runtime, appId) {
    const resolved = await resolveConnectedLarkOwner(bot, runtime, appId)
    if (!resolved.ok) {
      return { available: false, lastActivityAt: 0, reason: resolved.reason }
    }
    return { available: true, lastActivityAt: Math.max(1, resolved.lastActivityAt) }
  },

  async openAnchorThread({
    bot,
    sessionId,
    summary,
    runtime,
    appId: requestedAppId,
    untilCommitted
  }): Promise<ContinueInConnectorAnchor> {
    const resolved = await resolveConnectedLarkOwner(bot, runtime, requestedAppId)
    if (!resolved.ok) {
      throw new ContinueInConnectorError('channel_unavailable', resolved.reason, {
        channel: 'lark',
        ...(requestedAppId ? { appId: requestedAppId } : {})
      })
    }
    const { host, appId, ownerOpenId, client } = resolved
    const nonce = randomUUID().slice(0, 12)
    let rootMessageId = ''
    let resolvedChatId = ''
    try {
      const sent = await client.sendMessage({
        receiveIdType: 'open_id',
        receiveId: ownerOpenId,
        msgType: 'interactive',
        content: buildLarkAnchorCard(bot.name, summary),
        uuid: `continue-anchor-${sessionId.slice(-16)}-${nonce}`.slice(0, 48)
      })
      rootMessageId = sent.messageId
      resolvedChatId = sent.chatId ?? ''
    } catch (error) {
      throw new ContinueInConnectorError(
        'anchor_send_failed',
        `Failed to send Feishu / Lark anchor card: ${errorMessage(error)}`
      )
    }
    if (!rootMessageId) {
      throw new ContinueInConnectorError(
        'anchor_send_failed',
        'Feishu / Lark anchor card send did not return a message_id.'
      )
    }
    // Hold inbound replies to this anchor before Step 2 makes the topic visible on mobile.
    if (untilCommitted) {
      holdPendingLarkContinuation(appId, [rootMessageId], untilCommitted)
    }

    let threadId: string | undefined
    try {
      const openingMarkdown = formatAnchorThreadOpeningMarkdown(summary)
      const openingCard = await buildAnswerCard({
        markdown: openingMarkdown,
        plain: openingMarkdown
      })
      const replied = await client.replyMessage({
        messageId: rootMessageId,
        msgType: 'interactive',
        content: openingCard,
        replyInThread: true,
        uuid: `continue-open-${sessionId.slice(-16)}-${nonce}`.slice(0, 48)
      })
      threadId = replied.threadId
      if (untilCommitted) {
        holdPendingLarkContinuation(
          appId,
          [rootMessageId, threadId, replied.messageId],
          untilCommitted
        )
      }
      if (!resolvedChatId && replied.chatId) {
        resolvedChatId = replied.chatId
      }
    } catch (error) {
      const recall = await recallAnchorOrReport(client, rootMessageId)
      const recallNote = recall.recalled
        ? ''
        : ` Anchor card ${rootMessageId} could not be recalled (${recall.recallError}).`
      throw new ContinueInConnectorError(
        'topic_reply_failed',
        `Sent anchor card to Feishu / Lark DM, but opening the topic thread failed (no link written): ${errorMessage(error)}.${recallNote}`,
        {
          rootMessageId,
          anchorRecalled: recall.recalled,
          ...(recall.recalled ? {} : { recallError: recall.recallError })
        }
      )
    }

    if (!resolvedChatId) {
      resolvedChatId =
        host.stateStore.listSeenPeople(appId).find((p) => p.openId === ownerOpenId)?.dmChatId ?? ''
    }
    const containerId = threadId || rootMessageId
    host.stateStore.upsertThread({
      appId,
      threadId: containerId,
      rootMessageId,
      chatId: resolvedChatId || `open_id:${ownerOpenId}`,
      botId: bot.id,
      direct: true
    })
    try {
      await host.stateStore.flush({ throwOnError: true })
    } catch (error) {
      const recall = await recallAnchorOrReport(client, rootMessageId)
      const recallNote = recall.recalled
        ? ''
        : ` Anchor card ${rootMessageId} could not be recalled (${recall.recallError}).`
      throw new ContinueInConnectorError(
        'topic_reply_failed',
        `Opened the Feishu / Lark topic, but saving its routing failed (no link written): ${errorMessage(error)}.${recallNote}`,
        {
          rootMessageId,
          anchorRecalled: recall.recalled,
          ...(recall.recalled ? {} : { recallError: recall.recallError })
        }
      )
    }

    return {
      source: 'lark',
      externalId: larkConversationExternalId(appId, containerId),
      chatId: resolvedChatId || `open_id:${ownerOpenId}`,
      rootMessageId,
      ...(threadId ? { threadId } : {}),
      appId,
      account: larkReplyAccount(appId),
      openerName: host.stateStore.findSeenPersonName(appId, ownerOpenId),
      title: summary.title
    }
  },

  async afterLinked({ runtime }) {
    const host = await resolveLarkHost(runtime)
    if (!host) {
      return
    }
    host.bridge.startWatching()
    host.repliesFilled()
  }
}
