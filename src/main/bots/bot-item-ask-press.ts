// Deterministic recording of a pressed choice button on an item's Needs-you Slack card.
import { createHash } from 'node:crypto'
import { slackMembersOf, type Bot } from '../../shared/bot-types'
import { BOT_TEAMMATE_FALLBACK_NAME, botShareGivenName } from '../../shared/bots/bot-home-of'
import { botItemQuestionShape, botItemQuickReplyText } from '../../shared/bots/bot-item-ask'
import { formatBotItemNumber } from '../../shared/bots/bot-items'
import { botShareUsable } from '../../shared/bots/bot-team-shares'
import {
  cloudConversation,
  type ConnectorAsker,
  type ConnectorChoiceRef,
  type ConnectorCloudFeature
} from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { slackActionArgs } from '../connector-cloud/connector-slack-text'
import type { Delivery } from '../external-conversations/external-conversation-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotItemError } from './bot-item-error'
import {
  botItemQuestionOriginEnabled,
  parseBotItemAskChoice,
  slackActionRef,
  slackChannelThreadPlace,
  type ParsedBotItemAskChoice,
  type SlackChannelThreadPlace
} from './bot-item-question-origin-card'
import type { BotItemQuestionOriginDeps } from './bot-item-question-origin-post'
import {
  markBotItemOriginAskPressed,
  runtimeBotItemQuestionOrigin
} from './bot-item-question-origin-runtime'
import type { BotItemOwnerActor } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemRecord } from './bot-items-schema'

export { parseBotItemAskChoice, type ParsedBotItemAskChoice }

// `post-${postId}` must fit connector ref messageId's 128-char cap.
const MAX_POST_ID_CHARS = 123

export type BotItemAskPressInput = {
  botId: string
  link: Pick<
    ExternalConversationLink,
    'source' | 'externalId' | 'sessionId' | 'paneKey' | 'bot' | 'slackPlace'
  >
  deliveryId: string
  choice: ConnectorChoiceRef
  asker?: ConnectorAsker
}

export type BotItemAskPressDeps = Pick<
  BotItemQuestionOriginDeps,
  'enabled' | 'linkOfChat' | 'act' | 'reply' | 'cloudFeatures' | 'signedOut' | 'runningTurn' | 'now'
> & {
  viewRows: BotItemsRemote['viewRows']
  ownerCommentByRequest: BotItemsRemote['ownerCommentByRequest']
  ownerComment: BotItemsRemote['ownerComment']
  bot: (botId: string) => Pick<Bot, 'members' | 'shares' | 'slack' | 'slackApps'> | undefined
  hostAccountId: () => string | null
  markPressed: (uid: string, askEventId: number) => void
  changed: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'chatId'>[]) => void
  sendOwedMail: () => void
}

/** Deterministic post id for a stale-ask notice so connector redelivery of `deliveryId` dedupes it. */
export function botItemAskStalePostId(deliveryId: string): string {
  const id = `item-ask-stale:${deliveryId}`
  if (id.length <= MAX_POST_ID_CHARS) {
    return id
  }
  return `item-ask-stale-${createHash('sha256').update(id).digest('base64url')}`
}

export function botItemAskStaleText(number: number): string {
  return `${formatBotItemNumber(number)} already moved on; that choice wasn't recorded. [Open in Orca](item:${number})`
}

/** Resolves an authorized presser (bot owner, usable account share, or Slack Who can ask member) to
 *  an item owner-comment actor; null when `asker` is missing, a Slack app, or not authorized. */
export function resolveBotItemAskPressActor(
  asker: ConnectorAsker | undefined,
  bot: Pick<Bot, 'members' | 'shares' | 'slack' | 'slackApps'> | undefined,
  teamId: string,
  hostAccountId: string | null
): BotItemOwnerActor | null {
  if (!asker || asker.app) {
    return null
  }
  if (asker.role === 'owner') {
    return { kind: 'owner' }
  }
  if (asker.viaAccount) {
    if (hostAccountId && asker.viaAccount === hostAccountId) {
      return { kind: 'owner' }
    }
    const share = bot?.shares?.find(
      (entry) =>
        entry.kind === 'account' && entry.accountId === asker.viaAccount && botShareUsable(entry)
    )
    if (share) {
      return {
        kind: 'owner',
        person: {
          accountId: asker.viaAccount,
          name: asker.name?.trim() || botShareGivenName(bot ?? {}, asker.viaAccount)
        }
      }
    }
  }
  if (bot && slackMembersOf(bot, teamId).some((member) => member.id === asker.userId)) {
    return {
      kind: 'owner',
      person: {
        accountId: `slack:${asker.userId}`,
        name: asker.name?.trim() || BOT_TEAMMATE_FALLBACK_NAME
      }
    }
  }
  return null
}

async function postStaleNotice(
  deps: Pick<
    BotItemAskPressDeps,
    'enabled' | 'act' | 'reply' | 'cloudFeatures' | 'signedOut' | 'runningTurn' | 'now'
  >,
  botId: string,
  link: BotItemAskPressInput['link'],
  place: SlackChannelThreadPlace,
  itemNumber: number,
  deliveryId: string
): Promise<void> {
  if (!botItemQuestionOriginEnabled(deps) || deps.signedOut()) {
    return
  }
  const postId = botItemAskStalePostId(deliveryId)
  const text = botItemAskStaleText(itemNumber)
  const features = deps.cloudFeatures()
  const hasActions = features?.has('actions' satisfies ConnectorCloudFeature) === true
  if (hasActions) {
    await deps
      .act(
        {
          botId,
          verb: 'post',
          ref: slackActionRef(place),
          args: slackActionArgs({ postId, text }),
          turnFor: 'none'
        },
        () => false
      )
      ?.catch((error: unknown) =>
        console.warn('[bots] could not post stale item ask notice in its thread', error)
      )
    return
  }
  const conversation = cloudConversation(link)
  if (!conversation) {
    return
  }
  await deps
    .reply(
      {
        replyId: postId,
        conversation,
        turnId: deps.runningTurn(link) ?? (deps.now ?? Date.now)(),
        text,
        turnFor: 'none'
      },
      () => false
    )
    ?.catch((error: unknown) =>
      console.warn('[bots] could not reply stale item ask notice in its thread', error)
    )
}

/**
 * Records a Slack choice press on an item's Needs-you card directly via `ownerComment`, with no
 * chat turn started. Returns `null` when the press does not target an `item-ask:` card in a Slack
 * thread or DM so regular choice presses fall through unchanged.
 */
export async function handleBotItemAskPress(
  deps: BotItemAskPressDeps,
  input: BotItemAskPressInput
): Promise<Delivery | null> {
  const parsed = parseBotItemAskChoice(input.choice)
  if (!parsed) {
    return null
  }
  const place = slackChannelThreadPlace(input.link)
  if (!place) {
    return null
  }
  const actor = resolveBotItemAskPressActor(
    input.asker,
    deps.bot(input.botId),
    place.teamId,
    deps.hostAccountId()
  )
  if (!actor) {
    return { outcome: 'accepted' }
  }
  const rows = await deps.viewRows([parsed.uid])
  const item = rows.items[0]
  if (!item || item.ownerBotId !== input.botId) {
    return { outcome: 'accepted' }
  }
  // Only the Slack thread linked to the item's own chat may answer or receive a stale notice for it.
  const originLink = await deps.linkOfChat(input.botId, item.chatId)
  if (
    !originLink ||
    originLink.source !== input.link.source ||
    originLink.externalId !== input.link.externalId
  ) {
    return { outcome: 'accepted' }
  }
  // Check idempotency before status so a crash-redelivered press never posts a false stale notice.
  const recorded = await deps.ownerCommentByRequest(item.uid, input.deliveryId)
  if (recorded !== null) {
    deps.markPressed(item.uid, parsed.askEventId)
    deps.sendOwedMail()
    return { outcome: 'accepted' }
  }
  const questionEvent = rows.questions[item.uid]
  const shape =
    item.status === 'needs_you' &&
    item.questionEvent === parsed.askEventId &&
    questionEvent?.id === parsed.askEventId &&
    questionEvent.actor.kind === 'bot'
      ? botItemQuestionShape(questionEvent.data)
      : null
  const decision =
    shape && shape.decisions.length === 1 && !shape.decisions[0]!.multi ? shape.decisions[0]! : null
  const reply = decision?.replies[parsed.index]
  if (shape && decision && reply) {
    try {
      await deps.ownerComment(
        item.uid,
        botItemQuickReplyText(shape, decision, reply),
        actor,
        [],
        (deps.now ?? Date.now)(),
        input.deliveryId,
        parsed.askEventId
      )
      deps.markPressed(item.uid, parsed.askEventId)
      deps.changed([item])
      deps.sendOwedMail()
      return { outcome: 'accepted' }
    } catch (error) {
      if (
        !(error instanceof BotItemError) ||
        (error.code !== 'item_changed' && error.code !== 'item_closed')
      ) {
        throw error
      }
    }
  }
  await postStaleNotice(deps, input.botId, input.link, place, item.number, input.deliveryId)
  return { outcome: 'accepted' }
}

export function runtimeBotItemAskPress(runtime: OrcaRuntimeService): BotItemAskPressDeps {
  const origin = runtimeBotItemQuestionOrigin(runtime)
  const store = runtime.botItems.store()
  return {
    linkOfChat: origin.linkOfChat,
    act: origin.act,
    reply: origin.reply,
    cloudFeatures: origin.cloudFeatures,
    signedOut: origin.signedOut,
    runningTurn: origin.runningTurn,
    viewRows: (uids) => store.viewRows(uids),
    ownerCommentByRequest: (uid, requestId) => store.ownerCommentByRequest(uid, requestId),
    ownerComment: (...args) => store.ownerComment(...args),
    bot: (botId) => runtime.bots.list().find((entry) => entry.id === botId),
    hostAccountId: () => runtime.getConnectorCloud()?.signedInAccount() ?? null,
    markPressed: (uid, askEventId) => markBotItemOriginAskPressed(runtime, uid, askEventId),
    changed: (items) => runtime.botItems.changed(items),
    sendOwedMail: () => {
      void runtime.botItems
        .sendOwedMail()
        .catch((error: unknown) => console.warn('[bots] items: mailing a comment failed', error))
    }
  }
}
