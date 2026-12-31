// Reactions, edits and scheduled posts, kept beside the posts: an older build that rewrites a post's
// record never drops them, and the record a pending send replays stays as it was sent.
import type Database from '../../../../sqlite/sync-database'
import type {
  BotGroupActor,
  BotGroupPostMark,
  BotGroupScheduledPost
} from '#shared/bots/groups/bot-group-room-marks'
import { BOT_QUIET_MARKER, isQuietBotResult } from '#shared/bot-quiet-result'

/** The owner's rows are stored under a name no bot id can take. */
const OWNER = '@owner'
const actorId = (actor: BotGroupActor) => actor.id ?? OWNER
const actorOf = (id: unknown, name: unknown): BotGroupActor => ({
  id: id === OWNER ? null : String(id),
  name: String(name)
})

export function ensureBotGroupMarkTables(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_group_reactions (
      group_id TEXT NOT NULL, thread_id TEXT NOT NULL, post_id TEXT NOT NULL,
      actor_id TEXT NOT NULL, actor_name TEXT NOT NULL, emoji TEXT NOT NULL,
      UNIQUE (post_id, actor_id, emoji));
    CREATE INDEX IF NOT EXISTS bot_group_reactions_room ON bot_group_reactions(group_id, thread_id);
    CREATE TABLE IF NOT EXISTS bot_group_edits (
      post_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, thread_id TEXT NOT NULL,
      text TEXT NOT NULL, edited_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS bot_group_edits_room ON bot_group_edits(group_id, thread_id);
    CREATE TABLE IF NOT EXISTS bot_group_scheduled (
      id TEXT PRIMARY KEY, group_id TEXT NOT NULL, thread_id TEXT NOT NULL,
      actor_id TEXT NOT NULL, actor_name TEXT NOT NULL,
      text TEXT NOT NULL, due_at INTEGER NOT NULL, error TEXT,
      request_session TEXT, request_sequence INTEGER);`)
}

export function deleteBotGroupMarks(db: Database.Database, groupId: string): void {
  for (const table of ['bot_group_reactions', 'bot_group_edits', 'bot_group_scheduled']) {
    db.prepare(`DELETE FROM ${table} WHERE group_id = ?`).run(groupId)
  }
}

function scheduledOf(row: Record<string, unknown>): BotGroupScheduledPost {
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    ...(row.thread_id ? { threadId: String(row.thread_id) } : {}),
    author: actorOf(row.actor_id, row.actor_name),
    text: String(row.text),
    dueAt: Number(row.due_at),
    ...(row.error == null ? {} : { error: String(row.error) })
  }
}

export type BotGroupSearchRow = {
  postId: string
  threadId: string | undefined
  author: BotGroupActor
  text: string
  at: number
}

const foldedText = (text: string) => text.normalize('NFC').toLowerCase()

export class BotGroupMarkStore {
  constructor(private readonly db: Database.Database) {}

  /** Reactions on the room's posts, of those after `after` by id. */
  listBotGroupReactions(
    groupId: string,
    threadId: string | undefined,
    after = ''
  ): Map<string, BotGroupPostMark['reactions']> {
    const byPost = new Map<string, BotGroupPostMark['reactions']>()
    for (const row of this.db
      .prepare(
        `SELECT post_id, actor_id, actor_name, emoji FROM bot_group_reactions
         WHERE group_id = ? AND thread_id = ? AND post_id > ? ORDER BY rowid`
      )
      .all(groupId, threadId ?? '', after)) {
      const postId = String(row.post_id)
      const reactions = byPost.get(postId) ?? []
      byPost.set(postId, reactions)
      const emoji = String(row.emoji)
      const by = actorOf(row.actor_id, row.actor_name)
      const listed = reactions.find((reaction) => reaction.emoji === emoji)
      if (listed) {
        listed.by.push(by)
      } else {
        reactions.push({ emoji, by: [by] })
      }
    }
    return byPost
  }

  /** The size of each edit in the room after `after` by post id, without reading its words. */
  listBotGroupEditSizes(
    groupId: string,
    threadId: string | undefined,
    after: string
  ): Map<string, number> {
    return new Map(
      this.db
        .prepare(
          `SELECT post_id, octet_length(text) AS bytes FROM bot_group_edits
           WHERE group_id = ? AND thread_id = ? AND post_id > ?`
        )
        .all(groupId, threadId ?? '', after)
        .map((row) => [String(row.post_id), Number(row.bytes)])
    )
  }

  /** How many posts and replies a thread shows. */
  countBotGroupThreadPosts(groupId: string, threadId: string): number {
    const ofThread = `FROM bot_group_messages INDEXED BY bot_group_messages_thread
       WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ?`
    const shown = this.db
      .prepare(
        `SELECT coalesce(sum(
         (json_extract(record, '$.author.kind') = 'owner' OR json_extract(record, '$.posted') IS 1) +
         (SELECT count(*) FROM json_each(record, '$.turns') t
          WHERE instr(json_extract(t.value, '$.reply'), '${BOT_QUIET_MARKER}') = 0) +
         (SELECT count(*) FROM json_each(record, '$.remoteAsks') a
          WHERE json_extract(a.value, '$.reply.text') <> ''
            AND instr(json_extract(a.value, '$.reply.text'), '${BOT_QUIET_MARKER}') = 0)
       ), 0) AS n ${ofThread}`
      )
      .get(groupId, threadId)
    // Only these can be quiet, which hides a reply from the room and so from its count.
    const marked = this.db
      .prepare(
        `SELECT json_extract(t.value, '$.reply') AS reply
       FROM (SELECT record ${ofThread}), json_each(record, '$.turns') t
       WHERE instr(json_extract(t.value, '$.reply'), '${BOT_QUIET_MARKER}') > 0`
      )
      .all(groupId, threadId)
    return (
      Number(shown?.n ?? 0) + marked.filter((row) => !isQuietBotResult(String(row.reply))).length
    )
  }

  readBotGroupEdits(postIds: readonly string[]): Map<string, { text: string; at: number }> {
    const read = this.db.prepare('SELECT text, edited_at FROM bot_group_edits WHERE post_id = ?')
    return new Map(
      postIds.flatMap((id): [string, { text: string; at: number }][] => {
        const row = read.get(id)
        return row ? [[id, { text: String(row.text), at: Number(row.edited_at) }]] : []
      })
    )
  }

  setBotGroupEdit(
    place: { groupId: string; threadId?: string; postId: string },
    text: string,
    at: number
  ): void {
    this.db
      .prepare(
        `INSERT INTO bot_group_edits(post_id, group_id, thread_id, text, edited_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT(post_id) DO UPDATE SET text = excluded.text, edited_at = excluded.edited_at`
      )
      .run(place.postId, place.groupId, place.threadId ?? '', text, at)
  }

  setBotGroupReaction(
    place: { groupId: string; threadId?: string; postId: string },
    actor: BotGroupActor,
    emoji: string,
    on: boolean
  ): void {
    if (!on) {
      this.db
        .prepare('DELETE FROM bot_group_reactions WHERE post_id = ? AND actor_id = ? AND emoji = ?')
        .run(place.postId, actorId(actor), emoji)
      return
    }
    this.db
      .prepare(
        `INSERT OR IGNORE INTO bot_group_reactions(group_id, thread_id, post_id, actor_id, actor_name, emoji)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(place.groupId, place.threadId ?? '', place.postId, actorId(actor), actor.name, emoji)
  }

  countOtherBotGroupReactions(postId: string, actor: BotGroupActor, emoji: string): number {
    const row = this.db
      .prepare(
        'SELECT count(*) AS n FROM bot_group_reactions WHERE post_id = ? AND actor_id = ? AND emoji <> ?'
      )
      .get(postId, actorId(actor), emoji)
    return Number(row?.n ?? 0)
  }

  /** One group's scheduled posts, soonest first; every group's that can still post when omitted. */
  listBotGroupScheduled(groupId?: string): BotGroupScheduledPost[] {
    const rows =
      groupId === undefined
        ? this.db
            .prepare('SELECT * FROM bot_group_scheduled WHERE error IS NULL ORDER BY due_at')
            .all()
        : this.db
            .prepare('SELECT * FROM bot_group_scheduled WHERE group_id = ? ORDER BY due_at')
            .all(groupId)
    return rows.map(scheduledOf)
  }

  addBotGroupScheduled(
    post: BotGroupScheduledPost,
    /** The request a bot serves as it schedules this; a Stop of it keeps the post from going out. */
    request?: { sessions: string[]; sequence: number }
  ): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO bot_group_scheduled(id, group_id, thread_id, actor_id, actor_name, text, due_at,
           request_session, request_sequence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        post.id,
        post.groupId,
        post.threadId ?? '',
        actorId(post.author),
        post.author.name,
        post.text,
        post.dueAt,
        request?.sessions.join(' ') ?? null,
        request?.sequence ?? null
      )
  }

  readBotGroupScheduled(id: string): BotGroupScheduledPost | null {
    const row = this.db.prepare('SELECT * FROM bot_group_scheduled WHERE id = ?').get(id)
    return row ? scheduledOf(row) : null
  }

  readBotGroupScheduledRequest(id: string): { sessions: string[]; sequence: number } | null {
    const row = this.db
      .prepare('SELECT request_session, request_sequence FROM bot_group_scheduled WHERE id = ?')
      .get(id)
    return row?.request_session == null || row.request_sequence == null
      ? null
      : { sessions: String(row.request_session).split(' '), sequence: Number(row.request_sequence) }
  }

  /** Whether this very post still waits: one removed and scheduled again under its id is another. */
  isBotGroupScheduled({ id, text, dueAt }: BotGroupScheduledPost): boolean {
    const row = this.readBotGroupScheduled(id)
    return row !== null && row.text === text && row.dueAt === dueAt
  }

  failBotGroupScheduled(id: string, error: string): void {
    this.db.prepare('UPDATE bot_group_scheduled SET error = ? WHERE id = ?').run(error, id)
  }

  removeBotGroupScheduled(id: string): boolean {
    return (
      Number(this.db.prepare('DELETE FROM bot_group_scheduled WHERE id = ?').run(id).changes) > 0
    )
  }

  /** Posts and finished replies holding every word, as they read now, newest first. Hand-off and mail
   *  lines are Orca's own words, so only the owner's posts and bots' own posts count. */
  searchBotGroupPosts(
    groupId: string,
    words: readonly string[],
    limit: number
  ): BotGroupSearchRow[] {
    // SQLite folds only ASCII case, so it skips no text or word that has other letters.
    const folded = words.map(foldedText)
    const ascii = folded.filter((word) => /^[\x21-\x7e]+$/.test(word))
    const holds = ascii
      .map(() => ` AND (instr(lower(text), ?) > 0 OR text GLOB '*[^ -~]*')`)
      .join('')
    const rows: BotGroupSearchRow[] = []
    const found = this.db
      .prepare(
        `WITH m AS (
           SELECT id, sequence, CASE WHEN json_valid(record) THEN record ELSE '{}' END AS record
           FROM bot_group_messages WHERE group_id = ?),
         posts AS (
           SELECT m.id AS post_id, m.sequence, 0 AS reply,
             json_extract(m.record, '$.threadId') AS thread_id,
             json_extract(m.record, '$.author.id') AS author_id,
             json_extract(m.record, '$.author.name') AS author_name,
             json_extract(m.record, '$.createdAt') AS at,
             coalesce(e.text, json_extract(m.record, '$.text')) AS text
           FROM m LEFT JOIN bot_group_edits e ON e.post_id = m.id
           WHERE json_extract(m.record, '$.author.kind') = 'owner'
             OR json_extract(m.record, '$.posted') IS 1
           UNION ALL
           SELECT json_extract(t.value, '$.operationId'), m.sequence, 1,
             json_extract(m.record, '$.threadId'),
             json_extract(t.value, '$.botId'), json_extract(t.value, '$.botName'),
             json_extract(m.record, '$.createdAt'),
             coalesce(e.text, json_extract(t.value, '$.reply'))
           FROM m, json_each(m.record, '$.turns') t
             LEFT JOIN bot_group_edits e ON e.post_id = json_extract(t.value, '$.operationId')
           UNION ALL
           SELECT json_extract(a.value, '$.requestId'), m.sequence, 1,
             json_extract(m.record, '$.threadId'),
             'remote:' || json_extract(a.value, '$.environmentId') || ':' || json_extract(a.value, '$.botId'),
             json_extract(a.value, '$.name') || ' (' || json_extract(a.value, '$.computer') || ')',
             json_extract(m.record, '$.createdAt'),
             nullif(json_extract(a.value, '$.reply.text'), '')
           FROM m, json_each(m.record, '$.remoteAsks') a)
         SELECT * FROM posts WHERE text IS NOT NULL${holds}
         ORDER BY sequence DESC, reply DESC`
      )
      .iterate(groupId, ...ascii)
    for (const row of found) {
      const text = String(row.text)
      // Hidden from the room, so it takes no place among the hits.
      if (isQuietBotResult(text)) {
        continue
      }
      const searched = foldedText(text)
      if (!folded.every((word) => searched.includes(word))) {
        continue
      }
      rows.push({
        postId: String(row.post_id),
        threadId: row.thread_id == null ? undefined : String(row.thread_id),
        author: {
          id: row.author_id == null ? null : String(row.author_id),
          name: String(row.author_name ?? '')
        },
        text,
        at: Number(row.at ?? 0)
      })
      if (rows.length >= limit) {
        break
      }
    }
    return rows
  }
}
