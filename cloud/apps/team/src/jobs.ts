import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Message, Run, Job } from '../../../../src/shared/team/contracts.js'
import { type Db, id, TeamError } from './db.js'
import { appendMessage, updateRun } from './rooms.js'
import { runner } from './directory.js'

export const claim = runner.extend({ claimId: id })
export const progress = z.strictObject({
  instanceId: id,
  leaseId: id,
  phase: z.enum(['renew', 'running', 'needs_review']),
  reason: z.string().max(128).optional()
})
export const finish = z.discriminatedUnion('status', [
  z.strictObject({
    leaseId: id,
    resultId: id,
    status: z.literal('succeeded'),
    text: z.string().trim().min(1).max(16000)
  }),
  z.strictObject({
    leaseId: id,
    resultId: id,
    status: z.literal('failed'),
    reason: z.string().min(1).max(128)
  })
])
export const resolve = z.strictObject({
  resolutionId: id,
  decision: z.enum(['verified_not_started', 'verified_stopped']),
  note: z.string().min(1).max(256)
})

export async function sweep(db: Db) {
  const { rows } =
    await db.query(`SELECT r.data FROM runs r JOIN messages m ON m.id=r.trigger_id JOIN actors a ON a.id=m.author
    WHERE (r.status IN ('claimed','running') AND r.expires<=now()) OR
    (r.status='queued' AND (r.created<now()-interval '15 minutes' OR NOT a.active))`)
  for (const row of rows) {
    const queued = row.data.status === 'queued'
    await updateRun(
      db,
      row.data,
      queued ? 'failed' : 'needs_review',
      queued ? 'QUEUE_EXPIRED' : 'LEASE_EXPIRED'
    )
  }
  await db.query(
    `DELETE FROM requests WHERE scope LIKE 'claim:%' AND created<now()-interval '1 day'`
  )
}

async function context(db: Db, lane: string, joined: number, trigger: Message, agent: string) {
  const { rows } = await db.query(
    `SELECT data FROM messages
    WHERE room=$1 AND seq<$2 AND (id=$5 OR id=$3 OR (
    root IS NOT DISTINCT FROM $3::uuid AND seq>$4 AND author<>$6 AND
    seq>COALESCE((SELECT max(seq) FROM runs WHERE lane=$7 AND status='succeeded'),0)))
    ORDER BY (id=$5 OR id=$3) DESC NULLS LAST, seq DESC LIMIT 21`,
    [trigger.roomId, trigger.seq, trigger.threadRootId, joined, trigger.replyToId, agent, lane]
  )
  const history: Message[] = []
  let budget = 12000
  for (const { data } of rows) {
    if (history.length === 20 || budget <= 0) break
    history.push({ ...data, text: data.text.slice(0, budget) })
    budget -= data.text.length
  }
  return { context: history.sort((a, b) => a.seq - b.seq), omitted: rows.length - history.length }
}

export async function take(db: Db, input: z.infer<typeof claim>): Promise<{ jobs: Job[] }> {
  const { hostId, instanceId } = input
  const [item] = (
    await db.query(
      `SELECT r.*,a.bot,m.data AS trigger,b.joined FROM runs r
    JOIN agents a ON a.id=r.agent JOIN hosts h ON a.host=h.id
    JOIN members b ON b.room=r.room AND b.actor=r.agent AND b.active
    JOIN messages m ON m.id=r.trigger_id JOIN actors author ON author.id=m.author AND author.active
    WHERE r.status='queued' AND a.host=$1 AND h.instance=$2 AND h.seen>now()-interval '30 seconds'
    AND a.present AND a.published AND r.created>=now()-interval '15 minutes'
    AND NOT EXISTS (SELECT 1 FROM runs old WHERE old.lane=r.lane AND old.seq<r.seq
      AND old.status IN ('queued','running','claimed','needs_review'))
    ORDER BY r.created,r.seq,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED`,
      [hostId, instanceId]
    )
  ).rows
  if (!item) return { jobs: [] }
  const leaseId = randomUUID()
  const lease = await db.query(
    `UPDATE runs SET lease=$2, instance=$3,expires=now()+interval '60 seconds'
    WHERE id=$1 RETURNING expires`,
    [item.id, leaseId, instanceId]
  )
  const run = await updateRun(db, item.data, 'claimed')
  const snapshot = await context(db, item.lane, item.joined, item.trigger, item.agent)
  return {
    jobs: [
      {
        run,
        leaseId,
        leaseUntil: lease.rows[0].expires.toISOString(),
        localBotId: item.bot,
        sessionKey: item.lane,
        trigger: item.trigger,
        contextThrough: item.seq - 1,
        ...snapshot
      }
    ]
  }
}

export async function readRun(db: Db, key: string) {
  const [row] = (
    await db.query(
      'SELECT data,lease,instance,expires,expires>now() AS valid FROM runs WHERE id=$1',
      [key]
    )
  ).rows
  if (!row) throw new TeamError('UNKNOWN_RUN', 404)
  return {
    run: row.data as Run,
    lease: row.lease,
    instance: row.instance,
    valid: row.valid as boolean
  }
}
export async function renew(db: Db, key: string, input: z.infer<typeof progress>) {
  const { run, lease, instance, valid } = await readRun(db, key)
  if (
    lease !== input.leaseId ||
    instance !== input.instanceId ||
    !valid ||
    !['claimed', 'running'].includes(run.status)
  )
    throw new TeamError('LEASE_MISMATCH')
  if (input.phase === 'needs_review')
    return { run: await updateRun(db, run, 'needs_review', input.reason), action: 'reconcile' }
  const state =
    input.phase === 'running' && run.status === 'claimed'
      ? await updateRun(db, run, 'running')
      : run
  const { rows } = await db.query(
    "UPDATE runs SET expires=now()+interval '60 seconds' WHERE id=$1 RETURNING expires",
    [key]
  )
  return { run: state, action: 'continue', leaseUntil: rows[0].expires.toISOString() }
}

export async function complete(db: Db, key: string, input: z.infer<typeof finish>) {
  const { run, lease } = await readRun(db, key)
  if (lease !== input.leaseId || !['claimed', 'running', 'needs_review'].includes(run.status))
    throw new TeamError('LEASE_MISMATCH')
  await db.query('UPDATE runs SET result_id=$2 WHERE id=$1', [key, input.resultId])
  if (input.status === 'failed') return { run: await updateRun(db, run, 'failed', input.reason) }
  const [actor] = (await db.query('SELECT name FROM actors WHERE id=$1', [run.agentId])).rows
  const reply = await appendMessage(db, {
    roomId: run.roomId,
    authorId: run.agentId,
    authorName: actor.name,
    authorKind: 'agent',
    text: input.text,
    mentionIds: [],
    threadRootId: run.threadRootId,
    replyToId: run.triggerId,
    sourceRunId: key
  })
  return { run: await updateRun(db, run, 'succeeded', undefined, reply.messageId), reply }
}

export async function reconcile(db: Db, key: string, input: z.infer<typeof resolve>) {
  const { run } = await readRun(db, key)
  if (run.status !== 'needs_review') throw new TeamError('NOT_UNCERTAIN')
  await db.query(
    'INSERT INTO resolutions(run_id,resolution_id,decision,note) VALUES ($1,$2,$3,$4)',
    [key, input.resolutionId, input.decision, input.note]
  )
  return updateRun(db, run, 'failed', input.decision)
}
