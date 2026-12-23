import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { getRequestListener } from '@hono/node-server'
import { desktop, internal } from '../src/api.ts'
import { initialize, once, transaction } from '../src/db.ts'
import { setPublished } from '../src/directory.ts'
import { sweep } from '../src/jobs.ts'
import { createRoom, post } from '../src/rooms.ts'
import { serveJobs } from '../../../../src/main/team/worker.ts'
import simulator from './demo.cjs'

const { demo } = simulator
const members = [
  { actorId: '11111111-1111-4111-8111-111111111111', displayName: '小陈', maintainer: true },
  { actorId: '22222222-2222-4222-8222-222222222222', displayName: '小王' },
  { actorId: '33333333-3333-4333-8333-333333333333', displayName: '小李' }
]
export const ownerId = members[0].actorId

// One transaction, even if the first launch is interrupted. Never publish a real bot.
async function seedDemo(pool, signal) {
  const ids = demo.list().map((bot) => bot.localBotId)
  for (let i = 0; i < 90; i++) {
    signal.throwIfAborted()
    const ready = await transaction(pool, async (db) => {
      const { rows } = await db.query(
        'SELECT id,revision FROM agents WHERE host=$1 AND bot=ANY($2::text[]) AND present AND provider IS NULL',
        [demo.hostId, ids]
      )
      if (rows.length !== ids.length) return false
      await once(db, 'local-demo-v1', ownerId, {}, async () => {
        for (const bot of rows) {
          await setPublished(db, bot.id, { published: true, expectedRevision: bot.revision })
        }
        const room = await createRoom(db, ownerId, {
          title: '支付联调（模拟）',
          kind: 'group',
          members: [...members.slice(1).map((m) => m.actorId), ...rows.map((r) => r.id)]
        })
        await post(db, members[1].actorId, room.roomId, {
          clientMessageId: randomUUID(),
          mentionIds: [],
          text: '沙箱复现了重复回调。点选输入框上方的两个模拟 Agent，再发消息试试。'
        })
        return room.roomId
      })
      return true
    })
    if (ready) return
    await delay(500, undefined, { signal })
  }
  throw new Error('模拟执行器未能注册，请退出其他团队版测试进程后重试。')
}

export async function runLocalTeam({ pool, clients, runner, ready, signal, openDesktop }) {
  await initialize(pool, members)
  ready()
  clients.on('request', getRequestListener(desktop(pool).fetch))
  runner.on('request', getRequestListener(internal(pool).fetch))
  const timer = setInterval(
    () => void transaction(pool, sweep).catch(() => console.warn('Team maintenance failed')),
    5000
  )
  const done = new AbortController()
  const scope = AbortSignal.any([done.signal, signal])
  const worker = serveJobs(demo, scope)
  try {
    await seedDemo(pool, scope)
    const directory = await fetch('http://127.0.0.1:8787/v1/directory', {
      headers: { 'X-Member-Id': ownerId },
      signal: AbortSignal.any([scope, AbortSignal.timeout(5000)])
    })
    if (!directory.ok || !(await directory.json()).humans.some((m) => m.actorId === ownerId)) {
      throw new Error('团队服务未就绪。')
    }
    scope.throwIfAborted()
    await openDesktop(ownerId)
  } finally {
    clearInterval(timer)
    done.abort()
    await worker
    await pool.query("UPDATE orca_team.hosts SET seen='-infinity' WHERE id=$1", [demo.hostId])
  }
}
