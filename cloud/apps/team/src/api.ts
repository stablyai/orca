import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { Pool } from 'pg'
import { type Db, id, once, TeamError, transaction, visible } from './db.js'
import * as rooms from './rooms.js'
import * as agents from './directory.js'
import * as jobs from './jobs.js'

function service() {
  const app = new Hono()
  app.use('*', async (c, next) => {
    if (c.req.header('origin')) throw new TeamError('NO_BROWSER_ACCESS', 403)
    if (c.req.method !== 'GET' && !c.req.header('content-type')?.startsWith('application/json'))
      throw new TeamError('JSON_ONLY', 400)
    c.header('Cache-Control', 'no-store')
    await next()
  })
  app.use('*', bodyLimit({ maxSize: 256 * 1024 }))
  app.onError((error, c) => {
    const traceId = randomUUID()
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return c.json(
        { code: 'INVALID_INPUT', message: 'Invalid input', retryable: false, traceId },
        400
      )
    if (error instanceof TeamError)
      return c.json(
        { code: error.message, message: error.message, retryable: false, traceId },
        error.status
      )
    console.error('Team request failed', traceId, error.name, (error as { code?: string }).code)
    return c.json(
      { code: 'SERVICE_UNAVAILABLE', message: 'Service unavailable', retryable: true, traceId },
      503
    )
  })
  return app
}

const param = (c: Context, key: string) => id.parse(c.req.param(key))
const userId = (c: Context) => id.parse(c.req.header('X-Member-Id'))
const requestKey = (c: Context) => id.parse(c.req.header('Idempotency-Key'))

export function desktop(pool: Pool) {
  const app = service()
  async function member<T>(
    c: Context,
    work: (db: Db, user: string, maintainer: boolean) => Promise<T>
  ) {
    const user = userId(c)
    return transaction(
      pool,
      async (db) => {
        const [person] = (
          await db.query("SELECT maintainer FROM actors WHERE active AND id=$1 AND kind='human'", [
            user
          ])
        ).rows
        if (!person) throw new TeamError('UNKNOWN_MEMBER', 403)
        return work(db, user, person.maintainer)
      },
      c.req.method !== 'GET'
    )
  }
  const base = '/v1'
  app.get(base + '/directory', async (c) => {
    const { maintainer, ...directory } = await member(c, (db, _user, admin) =>
      agents.directory(db, admin)
    )
    c.header('X-Team-Maintainer', String(maintainer))
    return c.json(directory)
  })
  app.put(base + '/agents/:agent/publication', async (c) => {
    const agent = param(c, 'agent')
    const body = agents.publish.parse(await c.req.json())
    return c.json(
      await member(c, (db, user, admin) => {
        if (!admin) throw new TeamError('MAINTAINER_REQUIRED', 403)
        return once(db, `publish:${user}:${agent}`, requestKey(c), body, () =>
          agents.setPublished(db, agent, body)
        )
      })
    )
  })
  app.get(base + '/rooms', async (c) =>
    c.json({ rooms: await member(c, (db, user) => rooms.list(db, user)) })
  )
  app.post(base + '/rooms', async (c) => {
    const body = rooms.create.parse(await c.req.json())
    return c.json(
      await member(c, (db, user) =>
        once(db, 'room:' + user, requestKey(c), body, () => rooms.createRoom(db, user, body))
      )
    )
  })
  app.get(base + '/rooms/:room', async (c) =>
    c.json(await member(c, (db, user) => rooms.getRoom(db, user, param(c, 'room'))))
  )
  app.put(base + '/rooms/:room/members/:actor', async (c) => {
    const room = param(c, 'room'),
      actor = param(c, 'actor')
    const body = z.strictObject({ active: z.boolean() }).parse(await c.req.json())
    return c.json(
      await member(c, async (db, user) => {
        await visible(db, room, user)
        return once(db, `member:${user}:${room}:${actor}`, requestKey(c), body, () =>
          rooms.setMember(db, user, room, actor, body.active)
        )
      })
    )
  })
  app.post(base + '/rooms/:room/messages', async (c) => {
    const room = param(c, 'room'),
      body = rooms.send.parse(await c.req.json())
    return c.json(
      await member(c, async (db, user) => {
        await visible(db, room, user)
        return once(db, `message:${user}:${room}`, body.clientMessageId, body, () =>
          rooms.post(db, user, room, body)
        )
      })
    )
  })
  app.get(base + '/rooms/:room/events', async (c) => {
    const room = param(c, 'room')
    const { after, limit, waitSeconds } = z
      .object({
        after: z.coerce.number().int().min(0).max(2147483647).default(0),
        limit: z.coerce.number().int().min(1).max(200).default(100),
        waitSeconds: z.coerce.number().int().min(0).max(25).default(0)
      })
      .parse(c.req.query())
    const until = Date.now() + waitSeconds * 1000
    for (;;) {
      const page = await member(c, (db, user) => rooms.events(db, user, room, after, limit))
      if (page.events.length || Date.now() >= until || c.req.raw.signal.aborted) return c.json(page)
      await delay(350)
      if (c.req.raw.signal.aborted) return c.json(page)
    }
  })
  app.get(base + '/runs/:run', async (c) =>
    c.json(
      await member(c, async (db, user) => {
        const { run } = await jobs.readRun(db, param(c, 'run'))
        await visible(db, run.roomId, user)
        return run
      })
    )
  )
  return app
}

export function internal(pool: Pool) {
  const app = service()
  const base = '/internal/v1'
  app.post(base + '/heartbeat', async (c) => {
    const body = agents.heartbeat.parse(await c.req.json())
    return c.json(await transaction(pool, (db) => agents.register(db, body)))
  })
  app.post(base + '/claims', async (c) => {
    const body = jobs.claim.parse(await c.req.json())
    return c.json(
      await transaction(pool, (db) =>
        once(db, 'claim:' + body.hostId, body.claimId, body, () => jobs.take(db, body))
      )
    )
  })
  app.post(base + '/runs/:run/progress', async (c) => {
    const body = jobs.progress.parse(await c.req.json())
    return c.json(await transaction(pool, (db) => jobs.renew(db, param(c, 'run'), body)))
  })
  app.post(base + '/runs/:run/finish', async (c) => {
    const key = param(c, 'run'),
      body = jobs.finish.parse(await c.req.json())
    return c.json(
      await transaction(pool, (db) =>
        once(db, 'finish:' + key, body.resultId, body, () => jobs.complete(db, key, body))
      )
    )
  })
  app.post(base + '/runs/:run/resolve', async (c) => {
    const key = param(c, 'run'),
      body = jobs.resolve.parse(await c.req.json())
    return c.json(
      await transaction(pool, (db) =>
        once(db, 'resolve:' + key, body.resolutionId, body, () => jobs.reconcile(db, key, body))
      )
    )
  })
  return app
}
