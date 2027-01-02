import {
  BotGroupLatestSchema,
  BotGroupMessageSchema,
  type BotGroupMessage
} from '#shared/bots/groups/bot-group-schema'
import type { BotGroupRemoteAsk } from '#shared/bots/groups/bot-group'
import { isQuietBotResult, quietBotResultText } from '#shared/bot-quiet-result'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { parseRecord } from './bot-group-records-db'

export const MessageRecordSchema = lazyZodSchema(() =>
  BotGroupMessageSchema.omit({ sequence: true })
)

export type StoredSidebarLatest = {
  authorName: string | null
  text: string
  at: number
  sequence: number
  tie: number
  replyTie?: number
  threadId?: string
}

export function parseStoredSidebarLatest(raw: unknown): StoredSidebarLatest | null {
  const parsed = parseRecord(raw)
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const latest = BotGroupLatestSchema.safeParse(parsed).data
  if (!latest) {
    return null
  }
  const sequence = 'sequence' in parsed ? parsed.sequence : undefined
  const tie = 'tie' in parsed ? parsed.tie : undefined
  const replyTie = 'replyTie' in parsed ? parsed.replyTie : undefined
  const threadId = 'threadId' in parsed ? parsed.threadId : undefined
  if (
    typeof sequence !== 'number' ||
    !Number.isInteger(sequence) ||
    sequence < 0 ||
    typeof tie !== 'number' ||
    !Number.isInteger(tie) ||
    tie < -1 ||
    (replyTie !== undefined &&
      (typeof replyTie !== 'number' || !Number.isInteger(replyTie) || replyTie < 0)) ||
    (threadId !== undefined && typeof threadId !== 'string')
  ) {
    return null
  }
  return {
    ...latest,
    sequence,
    tie,
    ...(replyTie !== undefined ? { replyTie } : {}),
    ...(threadId !== undefined ? { threadId } : {})
  }
}

function compareLatestOrder(a: StoredSidebarLatest, b: StoredSidebarLatest): number {
  if (a.sequence !== b.sequence) {
    return a.sequence - b.sequence
  }
  if (a.tie !== b.tie) {
    return a.tie - b.tie
  }
  return (a.replyTie ?? 0) - (b.replyTie ?? 0)
}

type RoomPreviewCandidate = {
  roomThreadId: string
  latest: StoredSidebarLatest
  fromRecorded: boolean
}

function compareRoomId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareCandidatesByOrder(a: RoomPreviewCandidate, b: RoomPreviewCandidate): number {
  return (
    compareLatestOrder(a.latest, b.latest) ||
    a.latest.at - b.latest.at ||
    compareRoomId(a.roomThreadId, b.roomThreadId)
  )
}

function compareCandidatesByActivity(a: RoomPreviewCandidate, b: RoomPreviewCandidate): number {
  return (
    a.latest.at - b.latest.at ||
    compareLatestOrder(a.latest, b.latest) ||
    compareRoomId(a.roomThreadId, b.roomThreadId)
  )
}

export const BOT_GROUP_KEPT_FIELD_TRIGGERS: readonly string[] = (
  [
    ['bot_groups', 'remoteMembers'],
    ['bot_group_messages', 'images'],
    ['bot_group_messages', 'remoteAsks'],
    ['bot_group_messages', 'mailFollowUp'],
    ['bot_group_messages', 'serves'],
    ['bot_group_messages', 'answersPerson']
  ] as const
).map(([table, field]) => {
  const path = `'$.${field}'`
  const scope = field === 'mailFollowUp' ? "substr(NEW.id, 1, 5) = 'mail:' AND " : ''
  return `CREATE TRIGGER IF NOT EXISTS ${table}_keep_${field} AFTER UPDATE OF record ON ${table}
    WHEN ${scope}json_type(NEW.record, ${path}) IS NULL AND json_type(OLD.record, ${path}) IS NOT NULL
    BEGIN
      UPDATE ${table} SET record = json_set(record, ${path}, OLD.record -> ${path}) WHERE rowid = NEW.rowid;
    END;`
})

export function shouldKeepStoredSidebarLatest(
  rawLatest: unknown,
  deletedThreadId: string,
  deletedMessages: number
): boolean {
  const current = rawLatest ? parseStoredSidebarLatest(rawLatest) : null
  return Boolean(
    current &&
    ((current.threadId !== undefined && current.threadId !== deletedThreadId) ||
      (current.threadId === undefined && deletedMessages === 0))
  )
}

export function botGroupThreadDeletionStatements(
  groupId: string,
  threadId: string,
  ofThread: string,
  ops: string
): readonly [string, readonly string[]][] {
  return [
    [`DELETE FROM bot_group_worker_operations WHERE operation_id IN (${ops})`, [groupId, threadId]],
    [
      `DELETE FROM bot_group_peer_mail_operations WHERE operation_id IN (${ops})`,
      [groupId, threadId]
    ],
    [
      `DELETE FROM bot_group_pending WHERE group_id = ? AND operation_id IN (${ops})`,
      [groupId, groupId, threadId]
    ],
    [`DELETE FROM bot_group_operations WHERE message_id IN (${ofThread})`, [groupId, threadId]],
    [`DELETE FROM bot_group_remote_asks WHERE message_id IN (${ofThread})`, [groupId, threadId]],
    [
      `DELETE FROM bot_group_remote_handoffs WHERE group_id = ? AND message_id IN (${ofThread})`,
      [groupId, groupId, threadId]
    ],
    [
      'DELETE FROM bot_group_posted_replies WHERE group_id = ? AND thread_id = ?',
      [groupId, threadId]
    ],
    [
      'DELETE FROM bot_group_reply_intents WHERE group_id = ? AND thread_id = ?',
      [groupId, threadId]
    ],
    ['DELETE FROM bot_group_room_latest WHERE group_id = ? AND thread_id = ?', [groupId, threadId]]
  ]
}

export function selectLatestSurvivingRoomPreview(
  rooms: readonly string[],
  recordedByRoom: ReadonlyMap<string, StoredSidebarLatest>,
  readFallback: (roomThreadId: string) => StoredSidebarLatest | null
): StoredSidebarLatest | null {
  const candidates: RoomPreviewCandidate[] = []
  for (const roomThreadId of rooms) {
    const fallback = readFallback(roomThreadId)
    if (!fallback) {
      continue
    }
    const recorded = recordedByRoom.get(roomThreadId) ?? null
    const fallbackBeatsRecorded =
      !recorded ||
      fallback.sequence > recorded.sequence ||
      (fallback.sequence === recorded.sequence &&
        recorded.authorName === null &&
        fallback.authorName !== null)
    candidates.push(
      fallbackBeatsRecorded
        ? { roomThreadId, latest: fallback, fromRecorded: false }
        : { roomThreadId, latest: recorded, fromRecorded: true }
    )
  }
  if (candidates.length === 0) {
    return null
  }
  // Legacy unrecorded replies only know their post's sequence, so compare the whole set under one
  // transitive activity-timestamp order whenever any surviving room relies on an unrecorded reply.
  const useActivityOrder = candidates.some(
    (candidate) => !candidate.fromRecorded && candidate.latest.authorName !== null
  )
  const compare = useActivityOrder ? compareCandidatesByActivity : compareCandidatesByOrder
  let best = candidates[0]!
  for (let index = 1; index < candidates.length; index += 1) {
    const candidate = candidates[index]!
    if (compare(candidate, best) > 0) {
      best = candidate
    }
  }
  return best.latest
}

export function messageSidebarPreview(
  message: Omit<BotGroupMessage, 'sequence'>,
  remoteAnswerAt?: (ask: BotGroupRemoteAsk) => number | null
): { authorName: string | null; text: string; at: number; tie: number } | null {
  let replyCandidate: { authorName: string; text: string; at: number; tie: number } | null = null
  for (const turn of message.turns) {
    if (typeof turn.reply !== 'string' || !turn.reply.trim() || isQuietBotResult(turn.reply)) {
      continue
    }
    const text = sliceAtCodeUnitLimit(turn.reply.replace(/\s+/g, ' ').trim(), 500)
    if (!text) {
      continue
    }
    const at = Math.max(1, turn.endedAt ?? message.createdAt)
    if (!replyCandidate || at >= replyCandidate.at) {
      replyCandidate = { authorName: turn.botName, text, at, tie: 0 }
    }
  }
  for (const ask of message.remoteAsks ?? []) {
    if (ask.reply?.kind !== 'answer') {
      continue
    }
    const text = sliceAtCodeUnitLimit(
      quietBotResultText(ask.reply.text).replace(/\s+/g, ' ').trim(),
      500
    )
    if (!text) {
      continue
    }
    const at = Math.max(1, remoteAnswerAt?.(ask) ?? message.createdAt)
    if (!replyCandidate || at > replyCandidate.at) {
      replyCandidate = { authorName: ask.name, text, at, tie: 0 }
    }
  }
  if (replyCandidate) {
    return replyCandidate
  }
  if (message.author.kind !== 'owner') {
    return null
  }
  const images = message.images ?? []
  const prose = stripSentImagePromptMarkers(message.text, images.length).replace(/\s+/g, ' ').trim()
  const raw = prose
    ? prose
    : images.length === 1
      ? images[0].name
      : images.length > 1
        ? `${images.length} images`
        : ''
  const text = sliceAtCodeUnitLimit(raw, 500)
  return text ? { authorName: null, text, at: message.createdAt, tie: -1 } : null
}
