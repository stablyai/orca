import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { createPgFeed } from './pg-feed'

class FakeClient extends EventEmitter {
  ended = false
  async connect() {}
  async query() {}
  async end() {
    this.ended = true
  }
}

const database = (name: string) => ({
  host: 'localhost',
  port: 5432,
  database: name,
  user: 'u',
  password: 'p'
})

describe('createPgFeed', () => {
  it('keeps one session per database and reopens it after a drop', async () => {
    const clients: FakeClient[] = []
    const feed = createPgFeed({
      channel: 'tickets',
      connect: () => {
        const client = new FakeClient()
        clients.push(client)
        return client as never
      }
    })

    await feed.follow(database('a'))
    await feed.follow(database('a'))
    expect(clients).toHaveLength(1)

    clients[0].emit('error', new Error('terminated'))
    await feed.follow(database('a'))
    await feed.follow(database('b'))
    expect(clients.map((client) => client.ended)).toEqual([true, true, false])

    // A late end from a replaced session must not drop the live one.
    clients[1].emit('end')
    await feed.follow(database('b'))
    expect(clients).toHaveLength(3)

    clients[2].emit('notification')
    expect(feed.revision()).toBe(1)
    feed.stop()
  })
})
