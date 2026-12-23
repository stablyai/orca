import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Message, Room, Run } from '../../../../src/shared/team/contracts.js'
import { type Db, event, id, TeamError, visible } from './db.js'

const targets = z
  .array(id)
  .max(64)
  .refine((ids) => new Set(ids).size === ids.length)
export const create = z.strictObject({
  kind: z.enum(['direct', 'group']),
  members: targets,
  title: z.string().trim().min(1).max(120).optional()
})
export const send = z.strictObject({
  clientMessageId: id,
  text: z.string().trim().min(1).max(16000),
  mentionIds: targets,
  threadRootId: id.optional(),
  replyToId: id.optional()
})
export async function list(db: Db, user: string, room?: string): Promise<Room[]> {
  return (
    await db.query(
      `SELECT r.id AS "roomId", r.owner AS "ownerId", r.seq AS "lastSeq",
    CASE WHEN r.direct IS NULL THEN 'group' ELSE 'direct' END AS kind,
    COALESCE(a.name,r.title) AS title, array_agg(m.actor ORDER BY m.actor) AS members
    FROM rooms r JOIN members m ON m.room=r.id AND m.active LEFT JOIN actors a ON a.id=r.direct
    WHERE ($2::uuid IS NULL OR r.id=$2) GROUP BY r.id,a.name HAVING bool_or(m.actor=$1) ORDER BY r.title`,
      [user, room ?? null]
    )
  ).rows
}

export async function getRoom(db: Db, user: string, room: string) {
  const [current] = await list(db, user, room)
  if (!current) throw new TeamError('MEMBER_REMOVED', 403)
  return current
}

async function available(db: Db, actor: string) {
  const [a] = (
    await db.query(
      `SELECT a.name,a.kind FROM actors a LEFT JOIN agents b ON b.id=a.id
    WHERE a.id=$1 AND a.active AND (a.kind='human' OR (b.present AND b.published))`,
      [actor]
    )
  ).rows
  if (!a) throw new TeamError('INVALID_TARGET', 422)
  return a as { kind: 'human' | 'agent'; name: string }
}
async function change(db: Db, room: string, actorId: string, active: boolean) {
  const seq = await event(db, room, 'member.changed', { actorId, active })
  await db.query(
    `INSERT INTO members (room,actor,joined,active) VALUES ($1,$2,$3,$4)
    ON CONFLICT(room,actor) DO UPDATE SET active=$4, joined=$3`,
    [room, actorId, seq, active]
  )
}

export async function createRoom(db: Db, user: string, body: z.infer<typeof create>) {
  if (body.members.includes(user)) throw new TeamError('SELF_ALREADY_JOINED', 422)
  let direct: string | null = null
  let title = body.title
  const first = body.members[0]
  if (body.kind === 'direct') {
    if (!first || body.members.length !== 1) throw new TeamError('ONE_AGENT_REQUIRED', 422)
    const peer = await available(db, first)
    if (peer.kind !== 'agent') throw new TeamError('ONE_AGENT_REQUIRED', 422)
    direct = first
    title = peer.name
    const [prior] = (
      await db.query('SELECT id FROM rooms WHERE owner=$1 AND direct=$2', [user, first])
    ).rows
    if (prior) return getRoom(db, user, prior.id)
  }
  if (!title) throw new TeamError('TITLE_REQUIRED', 422)
  const room = randomUUID()
  await db.query('INSERT INTO rooms(id,owner,title,direct) VALUES ($1,$2,$3,$4)', [
    room,
    user,
    title,
    direct
  ])
  for (const member of [user, ...body.members]) {
    await available(db, member)
    await change(db, room, member, true)
  }
  return getRoom(db, user, room)
}

export async function setMember(
  db: Db,
  user: string,
  room: string,
  actor: string,
  active: boolean
) {
  const current = await getRoom(db, user, room)
  if (current.kind === 'direct' || current.ownerId !== user || actor === user)
    throw new TeamError('OWNER_REQUIRED', 403)
  if (current.members.includes(actor) === active) return current
  if (active) await available(db, actor)
  await change(db, room, actor, active)
  if (!active) {
    const pending = await db.query(
      `SELECT r.data FROM runs r JOIN messages m ON m.id=r.trigger_id
      WHERE r.room=$1 AND r.status='queued' AND (r.agent=$2 OR m.author=$2)`,
      [room, actor]
    )
    for (const row of pending.rows) await updateRun(db, row.data, 'cancelled', 'MEMBER_REMOVED')
  }
  return getRoom(db, user, room)
}

export async function updateRun(
  db: Db,
  prior: Run,
  status: Run['status'],
  reason?: string,
  replyId?: string
) {
  const next: Run = { ...prior, status, updatedAt: new Date().toISOString(), reason, replyId }
  await db.query('UPDATE runs SET data=$2,status=$3 WHERE id=$1', [prior.runId, next, status])
  await event(db, prior.roomId, 'run.changed', next)
  return next
}

export async function appendMessage(
  db: Db,
  body: Omit<Message, 'seq' | 'createdAt' | 'messageId'>
) {
  const entry = { ...body, messageId: randomUUID(), createdAt: new Date().toISOString() }
  const seq = await event(db, body.roomId, 'message.created', entry)
  const message = { ...entry, seq }
  await db.query(
    `INSERT INTO messages (id,room,author,seq,client_id,source_run,root,data)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      message.messageId,
      body.roomId,
      body.authorId,
      seq,
      body.clientMessageId,
      body.sourceRunId,
      body.threadRootId,
      message
    ]
  )
  return message
}

async function reference(db: Db, room: string, key: string) {
  const [row] = (await db.query('SELECT data FROM messages WHERE room=$1 AND id=$2', [room, key]))
    .rows
  if (!row) throw new TeamError('INVALID_REFERENCE', 422)
  return row.data as Message
}

export async function post(db: Db, user: string, room: string, body: z.infer<typeof send>) {
  const current = await getRoom(db, user, room)
  const { threadRootId: root, replyToId } = body
  if (root && (await reference(db, room, root)).threadRootId)
    throw new TeamError('NO_NESTED_THREADS', 422)
  if (replyToId) {
    const reply = await reference(db, room, replyToId)
    if (
      reply.threadRootId !== root &&
      !(root && (replyToId === root || (!reply.threadRootId && reply.replyToId === root)))
    )
      throw new TeamError('INVALID_REFERENCE', 422)
  }
  const userInfo = await available(db, user)
  const mentionIds =
    current.kind === 'direct' ? current.members.filter((m) => m !== user) : body.mentionIds
  if (body.mentionIds.some((m) => !mentionIds.includes(m)))
    throw new TeamError('INVALID_TARGET', 422)
  const agents: string[] = []
  for (const member of mentionIds) {
    if (!current.members.includes(member)) throw new TeamError('INVALID_TARGET', 422)
    if ((await available(db, member)).kind === 'agent') agents.push(member)
  }
  const message = await appendMessage(db, {
    ...body,
    mentionIds,
    roomId: room,
    authorId: user,
    authorKind: 'human',
    authorName: userInfo.name
  })
  const runs: Run[] = []
  for (const agentId of agents) {
    const { joined } = (
      await db.query('SELECT joined FROM members WHERE room=$1 AND actor=$2', [room, agentId])
    ).rows[0]
    const lane = [room, root ?? 'main', agentId, joined].join('/')
    const run: Run = {
      runId: randomUUID(),
      agentId,
      roomId: room,
      triggerId: message.messageId,
      threadRootId: root,
      status: 'queued',
      updatedAt: message.createdAt
    }
    await db.query(
      `INSERT INTO runs (id,room,trigger_id,agent,lane,seq,status,data)
      VALUES ($1,$2,$3,$4,$5,$6,'queued',$7)`,
      [run.runId, room, run.triggerId, agentId, lane, message.seq, run]
    )
    await event(db, room, 'run.changed', run)
    runs.push(run)
  }
  return { message, runs }
}

export async function events(db: Db, user: string, room: string, after: number, limit: number) {
  await visible(db, room, user)
  const highWater: number = (await db.query('SELECT seq FROM rooms WHERE id=$1', [room])).rows[0]
    .seq
  const page = await db.query(
    `SELECT room AS "roomId",seq,kind,data FROM events
    WHERE room=$1 AND seq>$2 AND seq<=$3 ORDER BY seq LIMIT $4`,
    [room, after, highWater, limit]
  )
  const nextAfter = page.rows.at(-1)?.seq ?? after
  return { events: page.rows, nextAfter, highWater, hasMore: nextAfter < highWater }
}
