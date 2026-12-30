// A member's reply that names other members as @Name wakes them under the same person's post.
import {
  BOT_GROUP_CONTEXT_MAX,
  fitBotGroupContext,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import { botGroupReplyMentions } from '../../../shared/bots/groups/bot-group-mentions'
import { startsBotGroupRequest } from '../../../shared/bots/groups/bot-group-schema'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { readMarkdownProse } from '../../../shared/markdown/blank-markdown'
import { deliverTurn } from './bot-group-delivery'
import { quotedWords } from './bot-group-late-answer'
import { rootOf } from './bot-group-mail-root'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { isGroupRequestChainStopped } from './bot-group-request-chain'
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
    const bots = groups.runtime.parts.bots.records.list()
    const speakerActive =
      active(turn.botId, turn.sessionId) && !isGroupRequestChainStopped(groups, root, rootSequence)
    const { prose, linkData } = await readMarkdownProse(speakerActive ? reply.full : '')
    const named = botGroupReplyMentions(prose, room, bots, turn.botId, linkData).filter(
      ({ id }) => active(id) && !mailed.has(id) && bots.some((bot) => bot.id === id && !bot.paused)
    )
    if (!isCurrent()) {
      return []
    }
    const targets = named.map(({ id }) => id)
    if (targets.length === 0) {
      // Saved empty too: a replay after a named member resumes or joins still wakes no one.
      markHandedOff(groups, message.id, turn.operationId, [])
      return []
    }
    const { turns, contexts } = await reserveGroupTurns(
      groups,
      room,
      threadId,
      bots,
      targets,
      undefined,
      isCurrent
    )
    if (!isCurrent()) {
      return []
    }
    // Each woken member sees the part of the reply that named it, however long the reply or late
    // its history was taken.
    for (const woken of turns) {
      const start = named.find(({ id }) => id === woken.botId)?.start ?? 0
      const context = contexts.get(woken.operationId)
      if (context !== undefined) {
        contexts.set(woken.operationId, withNamingReply(context, turn, reply, start))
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
    const speaker = { kind: 'bot' as const, id: turn.botId, name: turn.botName }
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

/** `context` (the quoted history lines) holding the speaker's reply where it names this member: the
 *  saved reply when the mention is in it, else an excerpt around the mention, cut further around
 *  the mention until it alone fits the room-history budget. That line is kept and older lines go
 *  first to fit the rest. */
function withNamingReply(
  context: string,
  speaker: BotGroupTurn,
  reply: GroupMemberReply,
  mentionAt: number
): string {
  const lines: unknown[] = JSON.parse(context)
  const author = { kind: 'bot', id: speaker.botId, name: speaker.botName }
  const savedFrom = reply.full.length - reply.text.length
  const inSaved = mentionAt >= savedFrom
  const source = inSaved ? reply.text : reply.full
  const at = inSaved ? mentionAt - savedFrom : mentionAt
  let before = inSaved ? at : EXCERPT_BEFORE
  let after = inSaved ? source.length - at : EXCERPT_AFTER
  let text = excerpt(source, at, before, after)
  while (JSON.stringify([{ author, text }]).length > BOT_GROUP_CONTEXT_MAX) {
    before = Math.floor(before / 2)
    after = Math.floor(after / 2)
    text = excerpt(source, at, before, after)
  }
  const saidBySpeaker = (line: unknown, matches: (text: string) => boolean): boolean =>
    typeof line === 'object' &&
    line !== null &&
    'text' in line &&
    typeof line.text === 'string' &&
    matches(line.text) &&
    'author' in line &&
    JSON.stringify(line.author) === JSON.stringify(author)
  const index = lines.findIndex((line) => saidBySpeaker(line, (said) => said === text))
  if (index !== -1) {
    return fitBotGroupContext(lines, lines.length - index)
  }
  // Only the oldest line can be shortened; the kept line replaces it.
  const others = saidBySpeaker(lines[0], (said) => isShortened(said, reply.text))
    ? lines.slice(1)
    : lines
  return fitBotGroupContext([...others, { author, text }], 1)
}

/** Whether `text` is `full` with its middle cut out around an ellipsis. */
function isShortened(text: string, full: string): boolean {
  const cut = text.indexOf('…', Math.floor(text.length / 2) - 2)
  return (
    cut !== -1 &&
    text.length < full.length &&
    full.startsWith(text.slice(0, cut)) &&
    full.endsWith(text.slice(cut + 1))
  )
}

/** `source` from `before` units ahead of `at` to `after` units past it, marked where cut. */
function excerpt(source: string, at: number, before: number, after: number): string {
  const from = Math.max(0, at - before)
  const to = Math.min(source.length, at + after)
  return `${from > 0 ? '…' : ''}${source.slice(from, to)}${to < source.length ? '…' : ''}`
}
