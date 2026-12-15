import { ZodError } from 'zod'
import type { BotGroupMessage } from '../../shared/bots/bot-group'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import { botGroupRoomMailAddress } from '../../shared/bots/bot-group-room-mail'
import type { BotGroupRuntime } from './bot-group-runtime'
import { isRemoteAskInFlight } from './bot-group-remote'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'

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

function parseRemoteAnswerAt(createdAt: string): number {
  const parsed = Date.parse(exposeUtcTimestamp(createdAt) ?? createdAt)
  return Number.isFinite(parsed) ? parsed : Date.now()
}

/**
 * Copies answers that came back by mail onto their posts. Only mail the relay brought home on this
 * room's own conversation with that computer counts; the other computer threads its answer and its
 * "won't answer" notice on the question's id, and the answer carries the bot's answer marker. An
 * answer replaces a notice, never the reverse. Each post is merged as it is stored now.
 */
export function collectRemoteAnswers(
  groups: BotGroupRuntime,
  messages: readonly BotGroupMessage[],
  options?: { notify?: boolean }
): BotGroupMessage[] {
  const open = messages.filter((message) =>
    message.remoteAsks?.some((ask) => ask.reply?.kind !== 'answer')
  )
  if (open.length === 0) {
    return [...messages]
  }
  const db = groups.runtime.getOrchestrationDb()
  const updated = new Map<string, BotGroupMessage>()
  const read: string[] = []
  const advancedGroups = new Set<string>()
  // Keep the precheck and the merge on one snapshot, retaining mail for only one post at a time.
  groups.store.transaction(() => {
    for (const candidate of open) {
      if (!candidate.remoteAsks) {
        continue
      }
      const askCache = new Map<string, { rows: MessageRow[]; answer: MessageRow | undefined }>()
      const lookupAsk = (address: string, environmentId: string, requestId: string) => {
        const key = JSON.stringify([address, environmentId, requestId])
        let entry = askCache.get(key)
        if (!entry) {
          const rows = db.listBotGroupRemoteAnswerMessages(address, environmentId, requestId)
          entry = { rows, answer: rows.find((row) => isBotAnswer(row, requestId)) }
          askCache.set(key, entry)
        }
        return entry
      }
      const candidateAddress = botGroupRoomMailAddress(candidate.groupId)
      const mayHaveRows = candidate.remoteAsks.some(
        (ask) =>
          ask.reply?.kind !== 'answer' &&
          lookupAsk(candidateAddress, ask.environmentId, ask.requestId).rows.length > 0
      )
      if (!mayHaveRows) {
        continue
      }
      const current = groups.store.message(candidate.id)
      if (!current?.remoteAsks) {
        continue
      }
      const address = botGroupRoomMailAddress(current.groupId)
      let changed = false
      let latestAnswerAt: number | undefined
      const remoteAsks = current.remoteAsks.map((ask) => {
        if (ask.reply?.kind === 'answer') {
          return ask
        }
        const { rows, answer } = lookupAsk(address, ask.environmentId, ask.requestId)
        for (const row of rows) {
          if (row.read === 0) {
            read.push(row.id)
          }
        }
        if (answer) {
          changed = true
          if (answer.body.trim() && !isQuietBotResult(answer.body)) {
            const at = parseRemoteAnswerAt(answer.created_at)
            if (latestAnswerAt === undefined || at > latestAnswerAt) {
              latestAnswerAt = at
            }
          }
          return {
            ...ask,
            state: 'sent' as const,
            reply: {
              kind: 'answer' as const,
              text: sliceAtCodeUnitLimit(answer.body, SAVED_ANSWER_MAX),
              ...(answer.body.length > SAVED_ANSWER_MAX ? { truncated: true as const } : {})
            }
          }
        }
        if (rows.length > 0 && !ask.reply) {
          changed = true
          return { ...ask, state: 'sent' as const, reply: { kind: 'notice' as const } }
        }
        return ask
      })
      if (changed) {
        const next = { ...current, remoteAsks }
        groups.store.update(next)
        updated.set(candidate.id, next)
        if (
          latestAnswerAt !== undefined &&
          groups.store.setRoomLatest(current.groupId, current.threadId, latestAnswerAt)
        ) {
          advancedGroups.add(current.groupId)
        }
      }
    }
  })
  if (read.length > 0) {
    db.markAsRead(read, { kind: 'orca' })
  }
  if (options?.notify !== false) {
    for (const groupId of advancedGroups) {
      groups.changed(groupId)
    }
  }
  return messages.map((message) => updated.get(message.id) ?? message)
}

/** The bot's own answer, which carries the question's id; a notice carries none. */
export function isBotAnswer(row: Pick<MessageRow, 'payload'>, requestId: string): boolean {
  if (!row.payload) {
    return false
  }
  try {
    const payload: unknown = JSON.parse(row.payload)
    return (
      typeof payload === 'object' &&
      payload !== null &&
      'requestId' in payload &&
      payload.requestId === requestId &&
      'botAnswer' in payload
    )
  } catch {
    return false
  }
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

/** Mail for a room's remote members arrived: copy it onto the posts it answers, and open rooms
 *  re-read. Only the room's unread mail is read, each found by the post its question went with,
 *  so no room's history is read here. Mail is marked read once it is on its post or no post will
 *  take it, so it isn't looked up on every arrival; a room read still finds read mail by its
 *  question's id. Mail whose post couldn't be written stays unread for the next arrival. */
export function remoteRoomMailArrived(groups: BotGroupRuntime, groupId: string): void {
  try {
    const db = groups.runtime.getOrchestrationDb()
    const rows = db.listUnreadBotGroupRoomMail(botGroupRoomMailAddress(groupId))
    if (rows.length === 0) {
      groups.changed(groupId)
      return
    }
    if (!db.botGroupExists(groupId)) {
      db.markAsRead(
        rows.map((row) => row.id),
        { kind: 'orca' }
      )
      return
    }
    const settled: string[] = []
    const posts = new Map<string, { post: BotGroupMessage; mail: string[] }>()
    for (const row of rows) {
      const place = placeMail(groups, groupId, row.thread_id)
      if (place === 'settle') {
        settled.push(String(row.id))
      } else if (place !== 'wait') {
        const entry = posts.get(place.post.id) ?? { post: place.post, mail: [] }
        entry.mail.push(String(row.id))
        posts.set(place.post.id, entry)
      }
    }
    // One post at a time, so a post that can't be merged keeps no other answer back.
    for (const { post, mail } of posts.values()) {
      try {
        collectRemoteAnswers(groups, [post], { notify: false })
        settled.push(...mail)
      } catch (error) {
        console.warn('[bot-groups] could not read a remote member answer', error)
      }
    }
    if (settled.length > 0) {
      db.markAsRead(settled, { kind: 'orca' })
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
    const db = groups.runtime.getOrchestrationDb()
    for (const groupId of db.listBotGroupIdsWithUnreadRoomMail()) {
      remoteRoomMailArrived(groups, groupId)
    }
  } catch (error) {
    console.warn('[bot-groups] could not read stored remote member answers', error)
  }
}
