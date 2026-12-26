import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import pg from 'pg'
import { acquireLeadership, type Leadership } from './cloud-leader-lock.js'
import { openInMemoryCloudDatabase, type CloudDatabase } from './cloud-database.js'

const postgresUrl = process.env.ORCA_CLOUD_DATABASE_TEST_URL
const TABLE = 'cloud_leader_lock_late_reply_test'
const READ_TIMEOUT_MS = 300

// Holds the server's replies back while the connection itself stays up.
async function openReplyGate(target: URL) {
  let held: (() => void)[] | undefined
  const sockets = new Set<Socket>()
  const server = createServer((client) => {
    const upstream = connect(Number(target.port || 5432), target.hostname)
    for (const socket of [client, upstream]) {
      sockets.add(socket)
      socket.on('error', () => undefined)
    }
    client.on('data', (chunk) => upstream.write(chunk))
    client.on('close', () => upstream.destroy())
    upstream.on('data', (chunk) => {
      const deliver = (): void => void (client.destroyed || client.write(chunk))
      if (held) {
        held.push(deliver)
      } else {
        deliver()
      }
    })
    upstream.on('close', () => client.destroy())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = new URL(target)
  url.hostname = '127.0.0.1'
  url.port = String((server.address() as AddressInfo).port)
  // pg lets the URL override the client's own limit.
  url.searchParams.set('query_timeout', String(READ_TIMEOUT_MS))
  return {
    url: url.href,
    hold: () => {
      held = []
    },
    heldReplies: () => held?.length ?? 0,
    deliver: () => {
      const replies = held ?? []
      held = undefined
      replies.forEach((reply) => reply())
    },
    close: () => {
      sockets.forEach((socket) => socket.destroy())
      server.close()
    }
  }
}

describe.skipIf(!postgresUrl)(
  'leader transactions when a reply comes after the read timeout',
  () => {
    let admin: pg.Client
    let local: CloudDatabase
    let gate: Awaited<ReturnType<typeof openReplyGate>>
    let leader: Leadership
    let successor: Promise<Leadership>
    let order: string[]
    const stop = new AbortController()

    const lead = (databaseUrl: string): Promise<Leadership> =>
      acquireLeadership({
        databaseUrl,
        database: local,
        key: TABLE,
        signal: stop.signal,
        pollMs: 20,
        checkMs: 60_000
      })
    const insert = (tx: CloudDatabase, id: string) =>
      tx.query(`INSERT INTO ${TABLE} (id) VALUES (?)`, [id])
    const committed = async (): Promise<string[]> =>
      (await admin.query(`SELECT id FROM ${TABLE} ORDER BY id`)).rows.map((row) => row.id)

    beforeAll(async () => {
      local = await openInMemoryCloudDatabase([])
      admin = new pg.Client({ connectionString: postgresUrl })
      await admin.connect()
      await admin.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (id TEXT PRIMARY KEY)`)
    })

    beforeEach(async () => {
      await admin.query(`DELETE FROM ${TABLE}`)
      gate = await openReplyGate(new URL(postgresUrl!))
      leader = await lead(gate.url)
      order = []
      void leader.lost.then(() => order.push('old leader told'))
      successor = lead(postgresUrl!)
      void successor.then(() => order.push('new leader'))
      return async () => {
        await leader.release()
        await (await successor).release()
        gate.close()
      }
    })

    afterAll(async () => {
      stop.abort()
      await admin.query(`DROP TABLE IF EXISTS ${TABLE}`)
      await admin.end()
      await local.close()
    })

    async function expectNeverReused(): Promise<void> {
      // Started before the late reply, so on a kept connection it would run right behind it.
      const next = leader
        .transaction((tx) => insert(tx, 'next'))
        .then(
          () => 'committed',
          () => 'failed'
        )
      gate.deliver()
      expect(await next).toBe('failed')
      await successor
      expect(order).toEqual(['old leader told', 'new leader'])
      expect(await committed()).toEqual([])
    }

    it('commits nothing of the failed transaction, then or later', async () => {
      await expect(
        leader.transaction(async (tx) => {
          await insert(tx, 'first')
          gate.hold()
          await insert(tx, 'second')
        })
      ).rejects.toThrow('Query read timeout')
      expect(gate.heldReplies()).toBeGreaterThan(0)
      await expectNeverReused()
    })

    it('does not reuse the connection when the late reply is the rollback’s', async () => {
      await expect(
        leader.transaction(async (tx) => {
          await insert(tx, 'first')
          await tx.query('SELECT 1/0').catch((error: unknown) => {
            gate.hold()
            throw error
          })
        })
      ).rejects.toThrow('division by zero')
      expect(gate.heldReplies()).toBeGreaterThan(0)
      await expectNeverReused()
    })
  }
)
