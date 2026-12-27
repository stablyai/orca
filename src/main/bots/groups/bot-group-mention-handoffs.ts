// A member's reply that names other members as @Name wakes them under the same person's post.
import {
  botGroupContextLimit,
  botGroupTurnReplyText,
  fitBotGroupContext,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import {
  sliceAtCodeUnitLimit,
  sliceFromCodeUnitStart
} from '#shared/text/surrogate-safe-text-slice'
import { botGroupReplyMentions } from '../../../shared/bots/groups/bot-group-mentions'
import { startsBotGroupRequest } from '../../../shared/bots/groups/bot-group-schema'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { blankMarkdown } from '../../../shared/markdown/blank-markdown'
import { deliverTurn } from './bot-group-delivery'
import { quotedWords } from './bot-group-late-answer'
import { rootOf } from './bot-group-mail-root'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { GroupTurnOperation } from './bot-group-turn-operation'

/** A finished member turn's reply: whole, as mentions read it, and as saved for room history. */
type GroupMemberReply = { full: string; text: string }

/** Wakes each member `reply` names, on a line of its own under the post `message` serves; mail
 *  turns (peer replies, worker reports) follow mentions too, and a person's Stop ends the chain. */
export async function handOffGroupMentions(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  reply: GroupMemberReply,
  isCurrent: () => boolean
): Promise<void> {
  const { rootRequestId, rootSequence } = rootOf(message)
  const { groupId, threadId } = message
  const woken = await runKeyedSerializedOperation(groups.queues, groupId, async () => {
    if (!isCurrent()) {
      return []
    }
    // A turn's hand-offs are reserved once; a replayed end finds them marked and wakes no one.
    const speaking = groups.store
      .message(message.id)
      ?.turns.find((candidate) => candidate.operationId === turn.operationId)
    const root = groups.store.message(rootRequestId)
    if (!speaking || speaking.handedOff || !root || !startsBotGroupRequest(root)) {
      return []
    }
    const room = groups.store.room(groupId, threadId)
    // A person's Stop after the post holds every member; the speaker must be the same member session.
    const active = (botId: string, sessionId?: string) =>
      room.members.some(
        (member) =>
          member.botId === botId &&
          (sessionId === undefined || member.sessionId === sessionId) &&
          (member.stoppedThroughSequence ?? 0) < rootSequence
      )
    // A member this turn already mailed (a peer request, or its answer to the requester) wakes on
    // that mail, so naming it too would start a second turn.
    const mailed = new Set(speaking.mailed)
    const requester = groups.store.message(message.id)?.requester
    if (speaking.answer !== undefined && requester) {
      mailed.add(requester.id)
    }
    const bots = groups.runtime.bots.list()
    const named = active(turn.botId, turn.sessionId)
      ? botGroupReplyMentions(await blankMarkdown(reply.full), room, bots, turn.botId).filter(
          ({ id }) =>
            active(id) && !mailed.has(id) && bots.some((bot) => bot.id === id && !bot.paused)
        )
      : []
    if (!isCurrent()) {
      return []
    }
    if (named.length === 0) {
      // Saved empty too: a replay after a named member resumes or joins still wakes no one.
      markHandedOff(groups, message.id, turn.operationId, [])
      return []
    }
    const speaker = { kind: 'bot' as const, id: turn.botId, name: turn.botName }
    const excerpts = new Map(
      named.map(({ id, start }) => [
        id,
        namingExcerpt(speaker, reply, start, room.briefHistory, speaking.answer)
      ])
    )
    const targets = [...excerpts.keys()]
    const { turns, contexts } = await reserveGroupTurns(
      groups,
      room,
      threadId,
      bots,
      targets,
      undefined,
      { isCurrent, operationId: turn.operationId, excerpts }
    )
    if (!isCurrent()) {
      return []
    }
    // The naming turn may be outside the page, or already read by this member.
    for (const woken of turns) {
      const excerpt = excerpts.get(woken.botId)
      const context = contexts.get(woken.operationId)
      if (excerpt && context !== undefined) {
        contexts.set(
          woken.operationId,
          withNamingReply(context, speaker, excerpt, room.briefHistory)
        )
      }
    }
    const place = {
      groupId,
      ...(threadId ? { threadId } : {}),
      ...rootOf(message),
      serves: {
        id: rootRequestId,
        text: quotedWords(reply.full),
        from: { id: turn.botId, name: turn.botName, operationId: turn.operationId }
      }
    }
    const stored: BotGroupMessage[] = []
    // The marker and each woken line with its owed delivery commit together.
    groups.store.transaction(() => {
      markHandedOff(groups, message.id, turn.operationId, targets)
      for (const woken of turns) {
        stored.push(
          groups.store.append(
            {
              ...place,
              id: `handoff:${turn.operationId}:${woken.botId}`,
              author: speaker,
              // Room history for the other members; the room line renders from `requester`.
              text: `${turn.botName} asked ${woken.botName}`,
              createdAt: Date.now(),
              requester: { id: turn.botId, name: turn.botName },
              parentOperationIds: [turn.operationId],
              mentioned: true,
              turns: [woken]
            },
            contexts
          )
        )
      }
    })
    groups.changed(groupId)
    return stored
  })
  for (const line of woken) {
    for (const wokenTurn of line.turns) {
      void deliverTurn(groups, line, wokenTurn)
    }
  }
}

/** Records that a member's turn sent a peer request to `botId`; a send from no room turn has none. */
export function noteGroupTurnMailed(
  groups: BotGroupRuntime,
  sent: GroupTurnOperation | null | undefined,
  botId: string
): void {
  const operationId = sent && mailNotedOn(groups, sent)
  const message = operationId ? groups.store.operationMessage(operationId) : null
  if (!sent || !message) {
    return
  }
  const { wokenOperationId } = sent
  if (wokenOperationId) {
    groups.store.bindPeerMail(wokenOperationId, sent.operationId)
  }
  const adding = (botIds: string[] = []) => (botIds.includes(botId) ? botIds : [...botIds, botId])
  groups.store.update({
    ...message,
    turns: message.turns.map((turn) => {
      if (turn.operationId !== operationId) {
        return turn
      }
      if (!wokenOperationId) {
        return { ...turn, mailed: adding(turn.mailed) }
      }
      const { wokenMailed } = turn
      const botIds = adding(wokenMailed?.[wokenOperationId])
      return { ...turn, wokenMailed: { ...wokenMailed, [wokenOperationId]: botIds } }
    })
  })
}

/** Bound by the woken turn's own id at its first mail: the question its record names can change. */
const mailNotedOn = (
  { store }: BotGroupRuntime,
  { operationId, wokenOperationId }: GroupTurnOperation
) => (wokenOperationId && store.peerMailOperation(wokenOperationId)) || operationId

/** Whom a turn that no send opened mailed. */
export function wokenGroupTurnMailed(
  groups: BotGroupRuntime,
  sent: GroupTurnOperation
): string[] | undefined {
  const { wokenOperationId } = sent
  const operationId = mailNotedOn(groups, sent)
  const turns = groups.store.operationMessage(operationId)?.turns
  const turn = turns?.find((candidate) => candidate.operationId === operationId)
  return wokenOperationId ? turn?.wokenMailed?.[wokenOperationId] : undefined
}

function markHandedOff(
  groups: BotGroupRuntime,
  messageId: string,
  operationId: string,
  handedOff: string[]
): void {
  const source = groups.store.message(messageId)
  if (source) {
    groups.store.update({
      ...source,
      turns: source.turns.map((turn) =>
        turn.operationId === operationId ? { ...turn, handedOff } : turn
      )
    })
  }
}

/** Around a mention past the saved tail of a long reply: what a woken member is asked to do. */
const EXCERPT_BEFORE = 1_000
const EXCERPT_AFTER = 3_000

type NamingExcerpt = { text: string; history: string }

/** Fit each recipient's mention before deciding how many earlier messages can stay. */
function namingExcerpt(
  author: BotGroupMessage['author'],
  reply: GroupMemberReply,
  mentionAt: number,
  briefHistory?: boolean,
  answer?: string
): NamingExcerpt {
  const savedFrom = reply.full.length - reply.text.length
  const inSaved = mentionAt >= savedFrom
  const source = inSaved ? reply.text : reply.full
  const at = inSaved ? mentionAt - savedFrom : mentionAt
  let before = inSaved ? at : EXCERPT_BEFORE
  let after = inSaved ? source.length - at : EXCERPT_AFTER
  let text = excerpt(source, at, before, after)
  const limit = botGroupContextLimit(briefHistory)
  const fits = (words: string) =>
    words.length <= limit && JSON.stringify([{ author, text: words }]).length <= limit
  while ((before || after) && !fits(text)) {
    // Keep a name near the end intact when it is the text before it that needs cutting.
    const radius = Math.floor(Math.max(before, after) / 2)
    before = Math.min(before, radius)
    after = Math.min(after, radius)
    text = excerpt(source, at, before, after)
  }
  // An answer sent to a peer belongs in unread history. Don't resend it with an already read mention.
  const joined = briefHistory && answer ? botGroupTurnReplyText(text, answer) : null
  if (joined && joined !== text) {
    // If the answer itself is long, shorten only that part. Keep the request intact.
    for (
      let size = Math.min(limit, joined.length - text.length);
      size > 0;
      size = Math.floor(size / 2)
    ) {
      const history = excerpt(joined, text.length, text.length, size)
      if (fits(history)) {
        return { text, history }
      }
    }
  }
  return { text, history: text }
}

function withNamingReply(
  context: string,
  author: BotGroupMessage['author'],
  { text, history }: NamingExcerpt,
  briefHistory?: boolean
): string {
  const lines: unknown[] = JSON.parse(context)
  const index = lines.findIndex(
    (line) =>
      typeof line === 'object' &&
      line !== null &&
      'text' in line &&
      (line.text === text || line.text === history) &&
      'author' in line &&
      JSON.stringify(line.author) === JSON.stringify(author)
  )
  return index === -1 ? fitBotGroupContext([...lines, { author, text }], 1, briefHistory) : context
}

/** `source` from `before` units ahead of `at` to `after` units past it, marked where cut. */
function excerpt(source: string, at: number, before: number, after: number): string {
  const from = Math.max(0, at - before)
  const to = Math.min(source.length, at + after)
  const text = sliceFromCodeUnitStart(sliceAtCodeUnitLimit(source, to), from)
  return `${from > 0 ? '…' : ''}${text}${to < source.length ? '…' : ''}`
}
