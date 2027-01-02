// Deterministic admission for legacy Slack item-card choice presses and shared actor attribution.
import { createHash } from 'node:crypto'
import { slackMembersOf, type Bot } from '#shared/bot-types'
import { BOT_TEAMMATE_FALLBACK_NAME, botShareGivenName } from '#shared/bots/chats/bot-home-of'
import { botItemQuestionShape, botItemQuickReplyText } from '#shared/bots/items/bot-item-ask'
import { botShareUsable } from '#shared/bots/sharing/bot-team-shares'
import {
  cloudConversation,
  type ConnectorAsker,
  type ConnectorChoiceRef,
  type ConnectorCloudFeature
} from '#shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { slackActionArgs } from '../../connector-cloud/connector-slack-text'
import type { Delivery } from '../../external-conversations/external-conversation-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BotItemError } from './bot-item-error'
import * as fmt from './bot-item-answer-format'
import {
  isBotItemAskChoicePostId,
  parseBotItemAskChoice,
  slackActionRef,
  type SlackChannelThreadPlace
} from './bot-item-question-origin-card'
import * as originRt from './bot-item-question-origin-runtime'
import { parseCanonicalSlackExternalId } from './bot-item-slack-origin'
import type { BotItemOwnerActor } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'
import * as bo from '../../telemetry/bot-outcomes'

export { parseBotItemAskChoice }

// `post-${postId}` must fit connector ref messageId's 128-char cap.
const MAX_POST_ID_CHARS = 123

type BotItemAskPressInput = {
  botId: string
  link: Pick<
    ExternalConversationLink,
    'source' | 'externalId' | 'sessionId' | 'paneKey' | 'bot' | 'muted' | 'slackPlace'
  >
  deliveryId: string
  choice: ConnectorChoiceRef
  asker?: ConnectorAsker
}

export type BotItemAskPressDeps = Pick<
  originRt.BotItemOriginRuntimeDeps,
  'linkOfChat' | 'act' | 'reply' | 'cloudFeatures' | 'signedOut' | 'runningTurn' | 'now'
> & {
  viewRows: BotItemsRemote['viewRows']
  itemSlackOrigin: BotItemsRemote['itemSlackOrigin']
  ownerCommentByRequest: BotItemsRemote['ownerCommentByRequest']
  ownerComment: BotItemsRemote['ownerComment']
  bot: (botId: string) => Pick<Bot, 'members' | 'shares' | 'slack' | 'slackApps'> | undefined
  hostAccountId: () => string | null
  hostId: () => Promise<string | null> | string | null
  changed: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'chatId'>[]) => void
  sendOwedMail: () => void
}

/** Deterministic post id for a stale-ask notice so connector redelivery of `deliveryId` dedupes it. */
function botItemAskStalePostId(deliveryId: string): string {
  const id = `item-ask-stale:${deliveryId}`
  if (id.length <= MAX_POST_ID_CHARS) {
    return id
  }
  return `item-ask-stale-${createHash('sha256').update(id).digest('base64url')}`
}

function botItemAskStaleText(): string {
  return "This question already moved on; that choice wasn't recorded. Check the item in Orca."
}

/** Resolves an authorized presser (bot owner, usable account share, or Slack Who can ask member) to
 *  an item owner-comment actor; null when `asker` is missing, a Slack app, or not authorized. */
export function resolveBotItemAskPressActor(
  asker: Pick<ConnectorAsker, 'userId' | 'role' | 'name' | 'viaAccount' | 'app'> | undefined,
  bot: Pick<Bot, 'members' | 'shares' | 'slack' | 'slackApps'> | undefined,
  teamId: string,
  hostAccountId: string | null
): BotItemOwnerActor | null {
  if (!asker || asker.app) {
    return null
  }
  if (asker.role === 'owner') {
    if (asker.viaAccount && (!hostAccountId || asker.viaAccount !== hostAccountId)) {
      return null
    }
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
    'act' | 'reply' | 'cloudFeatures' | 'signedOut' | 'runningTurn' | 'now'
  >,
  botId: string,
  link: BotItemAskPressInput['link'],
  place: SlackChannelThreadPlace,
  deliveryId: string
): Promise<void> {
  if (deps.signedOut()) {
    return
  }
  const postId = botItemAskStalePostId(deliveryId)
  const text = botItemAskStaleText()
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
 * Records a legacy Slack choice press on an item's Needs-you card directly via `ownerComment`, with
 * no chat turn started. Returns `null` only for ordinary non-item choices; unsafe or malformed
 * `item-ask:` / `item-ask-` choice IDs are refused without recording or falling through to chat.
 */
export const handleBotItemAskPress = (
  deps: BotItemAskPressDeps,
  input: BotItemAskPressInput
): Promise<Delivery | null> =>
  !isBotItemAskChoicePostId(input.choice)
    ? Promise.resolve(null)
    : bo.runSlackAnswerWithTelemetry(input.deliveryId, (s) => admitBotItemAskPress(deps, input, s))

/** The Slack thread the press came from; null unless this bot answers there. */
function pressedPlace({ link, botId }: BotItemAskPressInput) {
  const place = link.source === 'slack' ? parseCanonicalSlackExternalId(link.externalId) : null
  return !link.muted && link.bot?.kind === 'bot' && link.bot.botId === botId ? place : null
}

/** The one decision the item still waits on, if it is the question whose card was pressed. */
function askedQuestion(
  item: BotItemRecord,
  event: BotItemEventRecord | undefined,
  askEventId: number,
  origin: { botId: string; rootChatId: string }
) {
  if (
    item.status !== 'needs_you' ||
    item.questionEvent !== askEventId ||
    event?.id !== askEventId ||
    event.actor.kind !== 'bot' ||
    event.actor.botId !== origin.botId ||
    event.actor.chatId !== origin.rootChatId ||
    event.data.suppressSlackOriginCard === true
  ) {
    return null
  }
  const shape = botItemQuestionShape(event.data)
  const [decision, ...others] = shape?.decisions ?? []
  return shape && decision && others.length === 0 && !decision.multi ? { shape, decision } : null
}

async function admitBotItemAskPress(
  deps: BotItemAskPressDeps,
  input: BotItemAskPressInput,
  errStage: bo.SlackAnswerErrorStage
): Promise<Delivery> {
  const refuse = bo.askPressRefuser(input.deliveryId)
  const parsed = parseBotItemAskChoice(input.choice)
  const place = pressedPlace(input)
  if (!parsed || !place) {
    return refuse('prompt_unsupported', !parsed ? 'invalid_answer' : 'invalid_origin')
  }
  const accountId = deps.hostAccountId()
  const hostId = accountId ? await deps.hostId() : null
  if (!accountId || !hostId) {
    return refuse('prompt_unsupported', !accountId ? 'signed_out' : 'host_unavailable')
  }
  const bot = deps.bot(input.botId)
  const actor = resolveBotItemAskPressActor(input.asker, bot, place.teamId, accountId)
  if (!actor) {
    return refuse('prompt_unsupported', bot ? 'unauthorized_actor' : 'bot_not_found')
  }
  const rows = await deps.viewRows([parsed.uid])
  const item = rows.items[0]
  if (!item || item.ownerBotId !== input.botId) {
    return refuse('prompt_not_pending', 'item_not_found')
  }
  const origin = await deps.itemSlackOrigin(item.uid)
  if (
    !fmt.botItemOriginMatches(origin, {
      accountId,
      hostId,
      botId: input.botId,
      rootChatId: item.chatId,
      externalId: input.link.externalId
    })
  ) {
    return refuse('prompt_unsupported', 'origin_mismatch')
  }
  const originLink = await deps.linkOfChat(input.botId, origin.rootChatId)
  if (!fmt.botItemLinkMatchesOrigin(originLink, origin)) {
    return refuse('prompt_unsupported', 'origin_unlinked')
  }
  // Check idempotency before status so a crash-redelivered press never posts a false stale notice.
  const recorded = await deps.ownerCommentByRequest(item.uid, input.deliveryId)
  if (recorded !== null) {
    errStage.reason = 'done'
    deps.sendOwedMail()
    return { outcome: 'accepted' }
  }
  const question = askedQuestion(item, rows.questions[item.uid], parsed.askEventId, origin)
  const reply = question?.decision.replies[parsed.index]
  if (question && reply) {
    errStage.reason = 'answer_write_failed'
    try {
      const out = await deps.ownerComment(
        item.uid,
        botItemQuickReplyText(question.shape, question.decision, reply),
        actor,
        [],
        (deps.now ?? Date.now)(),
        input.deliveryId,
        parsed.askEventId
      )
      errStage.reason = 'done'
      if (!out?.unchanged) {
        bo.reportSlackQuestionCardAnswered()
      }
      deps.changed([item])
      deps.sendOwedMail()
      return { outcome: 'accepted' }
    } catch (error) {
      if (
        errStage.reason === 'done' ||
        !(error instanceof BotItemError) ||
        (error.code !== 'item_changed' && error.code !== 'item_closed')
      ) {
        throw error
      }
    }
  }
  await postStaleNotice(deps, input.botId, input.link, place, input.deliveryId)
  const reason = question && !reply ? 'invalid_answer' : 'stale_question'
  return refuse('prompt_not_pending', reason)
}

export function runtimeBotItemAskPress(runtime: OrcaRuntimeService): BotItemAskPressDeps {
  const origin = originRt.runtimeBotItemQuestionOrigin(runtime)
  const store = runtime.parts.bots.botItems.store()
  return {
    linkOfChat: origin.linkOfChat,
    act: origin.act,
    reply: origin.reply,
    cloudFeatures: origin.cloudFeatures,
    signedOut: origin.signedOut,
    runningTurn: origin.runningTurn,
    viewRows: (uids) => store.viewRows(uids),
    itemSlackOrigin: (uid) => store.itemSlackOrigin(uid),
    ownerCommentByRequest: (uid, requestId) => store.ownerCommentByRequest(uid, requestId),
    ownerComment: (...args) => store.ownerComment(...args),
    bot: (botId) => runtime.parts.bots.records.list().find((entry) => entry.id === botId),
    hostAccountId: () => runtime.parts.bots.getConnectorCloud()?.signedInAccount() ?? null,
    hostId: fmt.resolveBotItemRuntimeHostId,
    changed: (items) => runtime.parts.bots.botItems.changed(items),
    sendOwedMail: () => {
      void runtime.parts.bots.botItems
        .sendOwedMail()
        .catch((error: unknown) => console.warn('[bots] items: mailing a comment failed', error))
    }
  }
}
