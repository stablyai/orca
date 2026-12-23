import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Pool } from 'pg'
import { desktop, internal } from '../src/api.js'
import { initialize, transaction } from '../src/db.js'
import { sweep } from '../src/jobs.js'
import type {
  Job,
  RoomEvent,
  Room,
  Directory,
  Run,
  Message,
  Page
} from '../../../../src/shared/team/contracts.js'

const connectionString = process.env.TEAM_TEST_DATABASE_URL
test(
  'duplicate posts and late completions cannot fork a turn or cross room boundaries',
  { skip: !connectionString },
  async (t) => {
    const pool = new Pool({ connectionString })
    t.after(() => pool.end())
    const owner = randomUUID(),
      peer = randomUUID(),
      third = randomUUID()
    await initialize(pool, [
      { actorId: owner, displayName: 'Owner', maintainer: true },
      { actorId: peer, displayName: 'Dev' },
      { actorId: third, displayName: 'QA' }
    ])
    await assert.rejects(
      initialize(pool, [{ actorId: randomUUID(), displayName: 'Other', maintainer: true }], {
        freshOnly: true
      }),
      /already contains orca_team/
    )
    const clients = desktop(pool),
      worker = internal(pool)
    const hostId = randomUUID(),
      instanceId = randomUUID()
    async function api<T = unknown>(
      path: string,
      body?: unknown,
      who: string = owner,
      expected = 200
    ) {
      const service = path.startsWith('/internal/') ? worker : clients
      const response = await service.request(path, {
        method: !body ? 'GET' : /publication|members/.test(path) ? 'PUT' : 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Member-Id': who,
          'Idempotency-Key': randomUUID()
        },
        body: body ? JSON.stringify(body) : undefined
      })
      const result = await response.json()
      assert.equal(response.status, expected, JSON.stringify(result))
      return result as T
    }
    const host = {
      hostId,
      instanceId,
      bots: [
        { displayName: 'A', localBotId: 'A', provider: 'codex' },
        { displayName: 'B', localBotId: 'B', provider: 'claude' }
      ]
    }
    await api('/internal/v1/heartbeat', host)
    const { agents } = await api<Directory>('/v1/directory')
    assert.deepEqual(
      agents.map((agent) => agent.provider),
      ['codex', 'claude']
    )
    const ids = agents.map((agent) => agent.actorId)
    assert.equal(ids.length, 2)
    const a = ids[0]!,
      b = ids[1]!
    for (const agent of ids)
      await api('/v1/agents/' + agent + '/publication', { published: true, expectedRevision: 0 })
    const direct = (who: string) => api<Room>('/v1/rooms', { kind: 'direct', members: [a] }, who)
    const [one, again, two] = await Promise.all([direct(owner), direct(owner), direct(peer)])
    assert.equal(one.roomId, again.roomId)
    assert.notEqual(one.roomId, two.roomId)
    await api('/v1/rooms/' + one.roomId + '/events', undefined, peer, 403)
    const { roomId } = await api<Room>('/v1/rooms', {
      kind: 'group',
      title: 'Checkout',
      members: [peer, third, a, b]
    })
    const base = '/v1/rooms/' + roomId
    const message = (text: string, mentionIds: string[]) => ({
      text,
      mentionIds,
      clientMessageId: randomUUID()
    })
    const post = (data: unknown, who: string = owner, status = 200) =>
      api<{ message: Message; runs: Run[] }>(base + '/messages', data, who, status)
    const talk = await post(message('Sandbox retries', []), third)
    assert.equal(talk.runs.length, 0)
    const emptyClaim = { hostId, instanceId, claimId: randomUUID() }
    assert.deepEqual(await api('/internal/v1/claims', emptyClaim), { jobs: [] })
    const question = message('Inspect retries', [a, b])
    const sent = await Promise.all(Array.from({ length: 20 }, () => post(question, peer)))
    assert.equal(new Set(sent.map((s) => s.message.messageId)).size, 1)
    assert.equal(sent[0]!.runs.length, 2)
    await post({ ...question, text: 'different' }, peer, 409)
    assert.deepEqual(await api('/internal/v1/claims', emptyClaim), { jobs: [] })
    const later = await post(message('Follow-up', [a]))
    const take = async () =>
      (
        await api<{ jobs: Job[] }>('/internal/v1/claims', {
          hostId,
          instanceId,
          claimId: randomUUID()
        })
      ).jobs as Job[]
    const pair = (await Promise.all([take(), take(), take()])).flat()
    assert.equal(pair.length, 2)
    assert.deepEqual(new Set(pair.map((i) => i.run.agentId)), new Set([a, b]))
    for (const job of pair.reverse()) {
      assert.equal(job.trigger.messageId, sent[0]!.message.messageId)
      assert.deepEqual(
        job.context.map((m) => m.text),
        ['Sandbox retries']
      )
      const path = '/internal/v1/runs/' + job.run.runId
      await api(path + '/progress', { leaseId: job.leaseId, instanceId, phase: 'running' })
      const output = {
        resultId: randomUUID(),
        leaseId: job.leaseId,
        status: 'succeeded',
        text: '@A done'
      }
      const replies = await Promise.all(
        Array.from({ length: 5 }, () => api<{ reply: Message }>(path + '/finish', output))
      )
      assert.equal(new Set(replies.map((r) => r.reply.messageId)).size, 1)
      await api(path + '/finish', { ...output, resultId: randomUUID() }, owner, 409)
    }
    const [next] = await take()
    assert.equal(next?.trigger.messageId, later.message.messageId)
    assert.deepEqual(await take(), [])
    const thread = await post({
      ...message('in thread', [a]),
      threadRootId: talk.message.messageId
    })
    const [sub] = await take()
    assert.equal(sub?.trigger.messageId, thread.message.messageId)
    assert.notEqual(sub?.sessionKey, next?.sessionKey)
    await transaction(pool, async (db) => {
      await db.query("UPDATE runs SET expires=now()-interval '5 seconds' WHERE id=$1", [
        next!.run.runId
      ])
      await sweep(db)
    })
    assert.equal((await api<Run>('/v1/runs/' + next!.run.runId)).status, 'needs_review')
    const blocked = await post(message('must wait', [a]))
    assert.deepEqual(await take(), [])
    await api('/v1/agents/' + a + '/publication', { published: false, expectedRevision: 1 })
    await api('/internal/v1/heartbeat', host)
    assert.equal((await api<Run>('/v1/runs/' + blocked.runs[0]!.runId)).status, 'cancelled')
    const reviewPath = '/internal/v1/runs/' + next!.run.runId
    const resolution = {
      resolutionId: randomUUID(),
      decision: 'verified_stopped',
      note: 'Checked local receipt'
    }
    const resolved = await api<Run>(reviewPath + '/resolve', resolution)
    assert.equal(resolved.status, 'failed')
    assert.deepEqual(await api(reviewPath + '/resolve', resolution), resolved)
    await api(
      reviewPath + '/finish',
      { resultId: randomUUID(), leaseId: next!.leaseId, status: 'succeeded', text: 'too late' },
      owner,
      409
    )
    await post(message('withdrawn', [a]), peer, 422)
    await api(base + '/members/' + third, { active: false })
    await api(base + '/events', undefined, third, 403)
    const log: RoomEvent[] = []
    for (;;) {
      const page = await api<Page>(base + '/events?limit=3&after=' + log.length, undefined, peer)
      log.push(...page.events)
      if (!page.hasMore) break
    }
    assert.deepEqual(
      log.map((e) => e.seq),
      log.map((_, i) => i + 1)
    )
    assert.equal(
      log.filter((e) => e.kind === 'message.created' && e.data.authorKind === 'agent').length,
      2
    )
  }
)
