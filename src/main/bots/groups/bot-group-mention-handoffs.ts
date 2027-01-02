// A member's reply that names other members as @Name wakes them under the same person's post.
import {
  BOT_GROUP_CONTEXT_MAX,
  botGroupRemoteKey,
  botGroupRoom,
  fitBotGroupContext,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupRemoteMember,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import { quietBotResultText } from '#shared/bot-quiet-result'
import { botGroupReplyMentions } from '../../../shared/bots/groups/bot-group-mentions'
import { startsBotGroupRequest } from '../../../shared/bots/groups/bot-group-schema'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { readMarkdownProse } from '../../../shared/markdown/blank-markdown'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { deliverTurn } from './bot-group-delivery'
import { quotedWords } from './bot-group-late-answer'
import { rootOf } from './bot-group-mail-root'
import { deliverRemoteAsks } from './bot-group-remote'
import { otherMemberNames } from './bot-group-remote-members'
import { remoteHandOffAsk, type RemoteQuestion } from './bot-group-remote-question'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import type { BotGroupRemoteHandOffIntent } from '../../runtime/orchestration/db/bot-groups/bot-group-store-db'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { GroupTurnOperation } from './bot-group-turn-operation'

/** A finished member turn's reply: whole, as mentions read it, and as saved for room history. */
type GroupMemberReply = { full: string; text: string }

/** Who wrote a reply that names members: a local bot by its id, a remote member by its key. */
type Speaker = {
  id: string
  name: string
  /** As room history names it, when that says more than `name`. */
  quotedAs?: string
  /** The turn, or remote answer, the reply ended. */
  operationId: string
  /** What the room row showing that reply answers to. */
  shownAs: string
}

type HandOffs = { lines: BotGroupMessage[]; questions: Map<string, RemoteQuestion> }

/** Wakes each member `reply` names, on a line of its own under the post `message` serves; mail
 *  turns (peer replies, worker reports) follow mentions too, and a person's Stop ends the chain. */
export async function handOffGroupMentions(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  reply: GroupMemberReply,
  isCurrent: () => boolean
): Promise<void> {
  const { rootSequence } = rootOf(message)
  const { groupId, threadId } = message
  const woken = await runKeyedSerializedOperation(groups.queues, groupId, async () => {
    if (!isCurrent()) {
      return null
    }
    // A turn's hand-offs are reserved once; a replayed end finds them marked and wakes no one.
    const speaking = groups.store
      .message(message.id)
      ?.turns.find((candidate) => candidate.operationId === turn.operationId)
    if (!speaking || speaking.handedOff) {
      return null
    }
    // The speaker must be the same member session, not stopped since the post.
    const speakerActive = groups.store
      .room(groupId, threadId)
      .members.some(
        (member) =>
          member.botId === turn.botId &&
          member.sessionId === turn.sessionId &&
          (member.stoppedThroughSequence ?? 0) < rootSequence
      )
    // A member this turn already mailed (a peer request, or its answer to the requester) wakes on
    // that mail, so naming it too would start a second turn.
    const mailed = new Set(speaking.mailed)
    const requester = groups.store.message(message.id)?.requester
    if (speaking.answer !== undefined && requester) {
      mailed.add(requester.id)
    }
    return reserveHandOffs(
      groups,
      message,
      {
        id: turn.botId,
        name: turn.botName,
        operationId: turn.operationId,
        shownAs: turn.operationId
      },
      speakerActive ? reply : { full: '', text: '' },
      mailed,
      (targets) => markHandedOff(groups, message.id, turn.operationId, targets),
      isCurrent
    )
  })
  deliverHandOffs(groups, woken)
}

/** The same for a remote member's answer, kept in its outbox until its hand-offs commit. */
export async function handOffRemoteAnswerMentions(
  groups: BotGroupRuntime,
  intent: BotGroupRemoteHandOffIntent,
  isCurrent: () => boolean
): Promise<void> {
  const { groupId, messageId, requestId, mailId } = intent
  const woken = await runKeyedSerializedOperation(groups.queues, groupId, async () => {
    if (
      !isCurrent() ||
      groups.pendingHomes.has(groupId) ||
      !groups.store.hasRemoteHandOff(mailId)
    ) {
      return null
    }
    const record = groups.db.botGroups.records.readBotGroupRecord(groupId)
    if (record === 'unreadable') {
      return null
    }
    if (record === 'missing') {
      groups.store.deleteRemoteHandOff(mailId)
      return null
    }
    const message = groups.store.message(messageId)
    const ask = message?.remoteAsks?.find((candidate) => candidate.requestId === requestId)
    if (!message || !ask || ask.reply?.kind !== 'answer') {
      groups.store.deleteRemoteHandOff(mailId)
      return null
    }
    const { threadId } = message
    const id = botGroupRemoteKey(ask)
    const room = botGroupRoom(record, threadId)
    if (!remoteMemberActive(groups, room, threadId, id, rootOf(message))) {
      groups.store.deleteRemoteHandOff(mailId)
      return null
    }
    const answer = quietBotResultText(
      groups.db.inbox.getMessageById(mailId)?.body ?? ask.reply.text
    )
    const done = { marked: false }
    const result = await reserveHandOffs(
      groups,
      message,
      {
        id,
        name: ask.name,
        quotedAs: `${ask.name} (${ask.computer})`,
        operationId: ask.requestId,
        shownAs: message.id
      },
      { full: answer, text: sliceTailAtCodeUnitLimit(answer, 16_000) },
      new Set(),
      () => {
        groups.store.deleteRemoteHandOff(mailId)
        done.marked = true
      },
      isCurrent
    )
    if (!done.marked && isCurrent()) {
      groups.store.deleteRemoteHandOff(mailId)
    }
    return result
  })
  deliverHandOffs(groups, woken)
}

/** Stop can't reach another computer, so a remote member counts as stopped once the whole room was,
 *  or once a question it was asked for this request was stopped. */
function remoteMemberActive(
  groups: BotGroupRuntime,
  room: BotGroup,
  threadId: string | undefined,
  key: string,
  { rootRequestId, rootSequence }: ReturnType<typeof rootOf>
): boolean {
  return (
    (room.remoteMembers ?? []).some((member) => botGroupRemoteKey(member) === key) &&
    room.members.some((member) => (member.stoppedThroughSequence ?? 0) < rootSequence) &&
    !linesSince(groups, room.id, threadId, rootSequence).some(
      (line) =>
        rootOf(line).rootRequestId === rootRequestId &&
        line.remoteAsks?.some((ask) => ask.stopped && botGroupRemoteKey(ask) === key)
    )
  )
}

function linesSince(
  groups: BotGroupRuntime,
  groupId: string,
  threadId: string | undefined,
  sequence: number
): BotGroupMessage[] {
  const lines: BotGroupMessage[] = []
  let before: number | undefined
  do {
    const page = groups.store.roomMessages(groupId, threadId, 40, before)
    lines.push(...page)
    before = page[0]?.sequence
  } while (before !== undefined && before > sequence)
  return lines
}

/** In the room's queue: a line for each member `reply` names that can take a turn now. */
async function reserveHandOffs(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  speaker: Speaker,
  reply: GroupMemberReply,
  skipped: ReadonlySet<string>,
  /** Saved with the lines, and empty too: a replay after a named member resumes or joins still
   *  wakes no one. */
  mark: (targets: string[]) => void,
  isCurrent: () => boolean
): Promise<HandOffs | null> {
  const { rootRequestId, rootSequence } = rootOf(message)
  const { groupId, threadId } = message
  const original = groups.store.message(rootRequestId)
  if (!original || !startsBotGroupRequest(original)) {
    return null
  }
  const room = groups.store.room(groupId, threadId)
  const bots = groups.runtime.parts.bots.records.list()
  const { prose, linkData } = await readMarkdownProse(reply.full)
  const named = botGroupReplyMentions(prose, room, bots, speaker.id, linkData).filter(
    ({ id }) =>
      !skipped.has(id) &&
      (room.members.some(
        // A person's Stop after the post holds every member.
        (member) => member.botId === id && (member.stoppedThroughSequence ?? 0) < rootSequence
      )
        ? bots.some((bot) => bot.id === id && !bot.paused)
        : remoteMemberActive(groups, room, threadId, id, { rootRequestId, rootSequence }))
  )
  if (!isCurrent()) {
    return null
  }
  const targets = named.map(({ id }) => id)
  if (targets.length === 0) {
    mark([])
    return null
  }
  const { turns, contexts, history, completed } = await reserveGroupTurns(
    groups,
    room,
    threadId,
    bots,
    targets,
    undefined,
    isCurrent
  )
  if (!isCurrent()) {
    return null
  }
  const author = { kind: 'bot' as const, id: speaker.id, name: speaker.name }
  // Each woken member sees the part of the reply that named it, however long the reply or late
  // its history was taken.
  const withReplyNaming = (id: string) => (context: string) =>
    withNamingReply(
      context,
      { ...author, name: speaker.quotedAs ?? speaker.name },
      reply,
      named.find((member) => member.id === id)?.start ?? 0
    )
  for (const woken of turns) {
    const context = contexts.get(woken.operationId)
    if (context !== undefined) {
      contexts.set(woken.operationId, withReplyNaming(woken.botId)(context))
    }
  }
  const view = {
    groupName: groups.store.get(groupId).name,
    peerNames: (member: BotGroupRemoteMember) =>
      otherMemberNames(room, bots, botGroupRemoteKey(member)),
    history,
    completed,
    postOf: (id: string) => groups.store.message(id)
  }
  const questions = new Map<string, RemoteQuestion>()
  const asks = (room.remoteMembers ?? []).flatMap((member) => {
    const key = botGroupRemoteKey(member)
    if (!targets.includes(key)) {
      return []
    }
    const { ask, question } = remoteHandOffAsk(
      member,
      original,
      speaker.name,
      view,
      withReplyNaming(key),
      room.announcement
    )
    questions.set(ask.requestId, question)
    return [ask]
  })
  const line = (id: string, name: string) => ({
    groupId,
    ...(threadId ? { threadId } : {}),
    rootRequestId,
    rootSequence,
    serves: {
      id: rootRequestId,
      text: quotedWords(reply.full),
      from: { id: speaker.id, name: speaker.name, operationId: speaker.shownAs }
    },
    id: `handoff:${speaker.operationId}:${id}`,
    author,
    // Room history for the other members; the room line renders from `requester`.
    text: `${speaker.name} asked ${name}`,
    createdAt: Date.now(),
    requester: { id: speaker.id, name: speaker.name },
    parentOperationIds: [speaker.operationId],
    mentioned: true as const
  })
  const lines: BotGroupMessage[] = []
  // The marker and each woken line with its owed delivery commit together.
  groups.store.transaction(() => {
    mark(targets)
    for (const woken of turns) {
      lines.push(
        groups.store.append({ ...line(woken.botId, woken.botName), turns: [woken] }, contexts)
      )
    }
    for (const ask of asks) {
      lines.push(
        groups.store.append({
          ...line(botGroupRemoteKey(ask), ask.name),
          turns: [],
          remoteAsks: [ask]
        })
      )
    }
  })
  return { lines, questions }
}

function deliverHandOffs(groups: BotGroupRuntime, woken: HandOffs | null): void {
  for (const line of woken?.lines ?? []) {
    // Marks its ask in flight before any reader can see the line.
    void deliverRemoteAsks(groups, line, woken?.questions ?? null)
    groups.changed(line.groupId)
    for (const turn of line.turns) {
      void deliverTurn(groups, line, turn)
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
  author: { kind: 'bot'; id: string; name: string },
  reply: GroupMemberReply,
  mentionAt: number
): string {
  const lines: unknown[] = JSON.parse(context)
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
