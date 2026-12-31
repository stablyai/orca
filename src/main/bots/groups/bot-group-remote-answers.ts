import { ZodError } from 'zod'
import {
  botGroupRemoteKey,
  type BotGroupMessage,
  type BotGroupRemoteAsk
} from '#shared/bots/groups/bot-group'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import { botGroupRoomMailAddress, isBotAnswer } from '#shared/bots/groups/bot-group-room-mail'
import { continuedRequest } from './bot-group-late-answer'
import { rootOf } from './bot-group-mail-root'
import type { BotGroupRuntime } from './bot-group-runtime'
import { isRemoteAskInFlight } from './bot-group-remote'
import { markGroupUnread } from './bot-group-unread'
import { shouldMarkGroupUnreadOnReply } from './bot-group-notification-policy'
import {
  flushDeferredGroupUnreadIfSettled,
  recordDeferredGroupUnread
} from './bot-group-deferred-unread'
import { quietBotResultText } from '#shared/bot-quiet-result'
import { exposeUtcTimestamp } from '../../runtime/orchestration/db/utc-timestamp'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

// How remote members' answers, which come back by mail, reach their posts and the room's readers.

/** A remote answer kept on its post; the whole answer stays in this computer's mail. */
const SAVED_ANSWER_MAX = 64_000
/** A room page's answer text, so a page of long answers stays far under the reply limit. */
const PAGE_ANSWER_BUDGET = 1_000_000
const PAGE_ANSWER_MAX = 16_000

/** Asks as a reader sees them: a `sending` ask whose handover is no longer running may or may not
 *  have reached its computer; its answer still lands if one comes. Long answers, remote ones and
 *  members' mailed answers alike, are shortened to the page's budget, newest posts first, so a
 *  page stays readable; the whole answer stays in mail. */
export function presentPageAnswers(messages: readonly BotGroupMessage[]): BotGroupMessage[] {
  let budget = PAGE_ANSWER_BUDGET
  const take = (text: string) => {
    const kept = sliceAtCodeUnitLimit(text, Math.min(PAGE_ANSWER_MAX, budget))
    budget -= kept.length
    return kept
  }
  const shown = new Map<string, BotGroupMessage>()
  for (const message of messages.toReversed()) {
    const turns = message.turns.some((turn) => turn.answer)
      ? message.turns.map((turn) => (turn.answer ? { ...turn, answer: take(turn.answer) } : turn))
      : message.turns
    if (!message.remoteAsks?.length) {
      shown.set(message.id, { ...message, turns })
      continue
    }
    shown.set(message.id, {
      ...message,
      turns,
      remoteAsks: message.remoteAsks.map((ask) => {
        const state =
          ask.state === 'sending' && !isRemoteAskInFlight(ask.requestId)
            ? ('unknown' as const)
            : ask.state
        if (ask.reply?.kind !== 'answer') {
          return { ...ask, state }
        }
        const answer = take(ask.reply.text)
        return {
          ...ask,
          state,
          reply: {
            kind: 'answer' as const,
            text: answer,
            ...(answer.length < ask.reply.text.length || ask.reply.truncated
              ? { truncated: true as const }
              : {})
          }
        }
      })
    })
  }
  return messages.map((message) => shown.get(message.id) ?? message)
}

/** Mail that waited longer is history, such as what an older version left unread. */
const NEWS_MAX_AGE_MS = 24 * 60 * 60_000

type WaitingAnswer = { groupId: string; postId: string; requestId: string; row: MessageRow }

/**
 * Places answers that came back by mail, in the order they arrived, each saved with its read mark.
 * Only mail the relay brought home on this room's own conversation with that computer counts; the
 * other computer threads its answers and its "won't answer" notice on the question's id. A read
 * looks up only questions without an answer; `arrived` mail may also hold later answers to others.
 * `outdated`: the room holds more than `messages` now. `tried`: mail placed, or left for a retry.
 */
type PlaceRemoteAnswersContext = Pick<BotGroupRuntime, 'ownsDatabase' | 'db' | 'store'> &
  Partial<Pick<BotGroupRuntime, 'deferredUnread'>> & {
    runtime: Parameters<typeof markGroupUnread>[0] & {
      parts: {
        orchestration: { getOrchestrationDb: () => BotGroupRuntime['db'] }
        bots?: {
          records?: {
            list?: () => readonly {
              id: string
              notifications?: { multiAgentMode?: 'inherit' | 'progress' | 'final-completion' }
            }[]
          }
        }
        window?: {
          windowOwnership?: { isFrozenForQuit: () => boolean } | null
        }
      }
    }
  }

export function placeRemoteAnswers(
  groups: PlaceRemoteAnswersContext,
  messages: readonly BotGroupMessage[],
  arrived = false
): { outdated: boolean; tried: ReadonlySet<string> } {
  const db = groups.runtime.parts.orchestration.getOrchestrationDb()
  const waiting = messages.flatMap(({ id: postId, groupId, remoteAsks = [] }) =>
    remoteAsks.flatMap(({ environmentId, requestId, reply }): WaitingAnswer[] =>
      arrived || reply?.kind !== 'answer'
        ? db.botGroups.mail
            .listBotGroupRemoteAnswerMessages(
              botGroupRoomMailAddress(groupId),
              environmentId,
              requestId,
              reply?.kind === 'answer'
            )
            .map((row) => ({ groupId, postId, requestId, row }))
        : []
    )
  )
  let outdated = false
  for (const answer of waiting.sort((a, b) => a.row.sequence - b.row.sequence)) {
    try {
      let placed: Placed = { changed: false }
      groups.store.transaction(() => {
        placed = placeAnswer(groups, answer)
        if (answer.row.read === 0) {
          db.inbox.markAsRead([answer.row.id], { kind: 'orca' })
        }
      })
      outdated ||= placed.changed
      // The read mark saved with it keeps an answer from being news twice.
      if (answer.row.read === 0) {
        if (placed.news) {
          noteAnswerNews(groups, answer)
        } else if (placed.changed) {
          const threadId = groups.store.message(answer.postId)?.threadId
          flushDeferredGroupUnreadIfSettled(groups, answer.groupId, threadId)
        }
      }
    } catch (error) {
      console.warn('[bot-groups] could not place a remote member answer', error)
    }
  }
  return { outdated, tried: new Set(waiting.map(({ row }) => row.id)) }
}

/** When this computer took the mail in; now, if its clock was set back since. */
function receivedAt(row: MessageRow): number {
  return Math.min(Date.parse(exposeUtcTimestamp(row.created_at) ?? '') || 0, Date.now())
}

/** No turn ends here for a member on another computer, so its mail raises the group's row. */
function noteAnswerNews(groups: PlaceRemoteAnswersContext, answer: WaitingAnswer): void {
  const at = receivedAt(answer.row)
  if (Date.now() - at > NEWS_MAX_AGE_MS) {
    return
  }
  const group = groups.store.get(answer.groupId)
  const threadId = groups.store.message(answer.postId)?.threadId
  if (!shouldMarkGroupUnreadOnReply(groups, group, threadId).shouldMarkUnread) {
    recordDeferredGroupUnread(groups, {
      groupId: group.id,
      threadId,
      folderWorkspaceId: group.folderWorkspaceId,
      at
    })
    return
  }
  groups.deferredUnread?.clearRoom(group.id, threadId)
  void markGroupUnread(groups.runtime, group.folderWorkspaceId, at).catch((error: unknown) =>
    console.warn('[bot-groups] could not mark a room unread', error)
  )
}

type Placed = { changed: boolean; news?: boolean }

/** The first answer stands under its post while that is the room's newest line, as a local member's
 *  does; any other is a line of its own at the bottom. An answer replaces a notice, never the
 *  reverse. Not `changed` when the post stays as it was. */
function placeAnswer(
  { store }: Pick<BotGroupRuntime, 'store'>,
  { postId, requestId, row }: WaitingAnswer
): Placed {
  const post = store.message(postId)
  const ask = post?.remoteAsks?.find((candidate) => candidate.requestId === requestId)
  if (!post || !ask) {
    return { changed: false }
  }
  const { groupId, threadId } = post
  const save = (reply: BotGroupRemoteAsk['reply']) =>
    store.update({
      ...post,
      remoteAsks: post.remoteAsks?.map((other) =>
        other === ask ? { ...ask, state: 'sent', reply } : other
      )
    })
  const first = ask.reply?.kind !== 'answer'
  if (!isBotAnswer(row, requestId)) {
    if (!ask.reply) {
      save({ kind: 'notice' })
      return { changed: true, news: true }
    }
    return { changed: !first }
  }
  // Read mail was placed already, or left out by a release that kept only the first answer.
  if (!first && row.read !== 0) {
    return { changed: true }
  }
  const reply = {
    kind: 'answer' as const,
    text: sliceAtCodeUnitLimit(row.body, SAVED_ANSWER_MAX),
    ...(row.body.length > SAVED_ANSWER_MAX ? { truncated: true as const } : {})
  }
  const text = quietBotResultText(row.body).trim()
  const news = text !== ''
  const showLatest = () => {
    if (news && row.read === 0) {
      const latest = { authorName: ask.name, text, at: receivedAt(row) }
      store.setLatest(groupId, latest, { mail: store.reserveReplyOrder() })
    }
  }
  if (first && store.roomMessages(groupId, threadId, 1)[0]?.sequence === post.sequence) {
    save(reply)
    showLatest()
    return { changed: true, news }
  }
  if (first) {
    // What stays marks the question as answered; its words are on the line below.
    save({ kind: 'answer', text: '' })
  }
  const { stopped: _stopped, error: _error, failure: _failure, ...member } = ask
  const answerId = first ? requestId : row.id
  store.append({
    id: `reply:${answerId}`,
    groupId,
    ...(threadId ? { threadId } : {}),
    author: { kind: 'bot', id: botGroupRemoteKey(ask), name: ask.name },
    text: '',
    createdAt: Date.now(),
    ...continuedRequest(rootOf(post), post),
    turns: [],
    // Not `sent`, which would say its author has read the room to here.
    remoteAsks: [{ ...member, requestId: answerId, state: 'unknown', reply }]
  })
  showLatest()
  return { changed: true, news }
}

/** Where a room mail goes: onto its post; settled, when no post will ever take it (none, another
 *  group's, or one whose record can't be read); or left unread, when it may be placed later. */
type MailPlace = { post: BotGroupMessage } | 'settle' | 'wait'

function placeMail(groups: BotGroupRuntime, groupId: string, threadId: unknown): MailPlace {
  if (!threadId) {
    return 'settle'
  }
  try {
    const post = groups.store.remoteAskMessage(String(threadId))
    if (!post) {
      // Posts are indexed when stored, before their question is sent, and older ones when the
      // store opens; only when that pass failed may a later start still place this mail.
      return groups.store.remoteAsksIndexed ? 'settle' : 'wait'
    }
    return post.groupId === groupId ? { post } : 'settle'
  } catch (error) {
    console.warn('[bot-groups] could not read the post a remote answer is for', error)
    return error instanceof ZodError || error instanceof SyntaxError ? 'settle' : 'wait'
  }
}

/** Mail for a room's remote members arrived: place it by the posts it answers, and open rooms
 *  re-read. Only the room's unread mail is read, each found by the post its question went with,
 *  so no room's history is read here. Mail is marked read once it is on its post or no post will
 *  take it, so it isn't looked up on every arrival; a room read still finds read mail by its
 *  question's id. Mail whose post couldn't be written stays unread for the next arrival. */
export function remoteRoomMailArrived(groups: BotGroupRuntime, groupId: string): void {
  try {
    const db = groups.runtime.parts.orchestration.getOrchestrationDb()
    const rows = db.botGroups.mail.listUnreadBotGroupRoomMail(botGroupRoomMailAddress(groupId))
    if (rows.length === 0) {
      groups.changed(groupId)
      return
    }
    if (!db.botGroups.records.botGroupExists(groupId)) {
      db.inbox.markAsRead(
        rows.map((row) => row.id),
        { kind: 'orca' }
      )
      return
    }
    const settled: string[] = []
    const placed: string[] = []
    const posts = new Map<string, BotGroupMessage>()
    for (const row of rows) {
      const place = placeMail(groups, groupId, row.thread_id)
      if (place === 'settle') {
        settled.push(String(row.id))
      } else if (place !== 'wait') {
        placed.push(String(row.id))
        posts.set(place.post.id, place.post)
      }
    }
    const { tried } = placeRemoteAnswers(groups, [...posts.values()], true)
    settled.push(...placed.filter((id) => !tried.has(id)))
    if (settled.length > 0) {
      db.inbox.markAsRead(settled, { kind: 'orca' })
    }
  } catch (error) {
    console.warn('[bot-groups] could not read a remote member answer', error)
  }
  groups.changed(groupId)
}

/** At startup: settle room mail that arrived while this build wasn't running, as if it had just
 *  come. Each room's unread mail is one seek in the inbox index. */
export function settleStoredRoomMail(groups: BotGroupRuntime): void {
  try {
    const db = groups.runtime.parts.orchestration.getOrchestrationDb()
    for (const groupId of db.botGroups.mail.listBotGroupIdsWithUnreadRoomMail()) {
      remoteRoomMailArrived(groups, groupId)
    }
  } catch (error) {
    console.warn('[bot-groups] could not read stored remote member answers', error)
  }
}
