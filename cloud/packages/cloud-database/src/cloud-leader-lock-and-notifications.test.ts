import { describe, expect, it } from 'vitest'
import {
  acquireLeadership,
  openCloudNotifications,
  openInMemoryCloudDatabase
} from './index.js'

describe('cloud-database helper exports', () => {
  it('delivers local notifications, unsubscribes, and rejects invalid channel names', async () => {
    const db = await openInMemoryCloudDatabase([])
    try {
      const notifications = openCloudNotifications({})
      const received: string[] = []
      const unsubscribe = await notifications.listen('connector_events', {
        onNotify: (payload) => received.push(payload),
        onReconnect: () => undefined
      })

      await notifications.notify(db, 'connector_events', 'ping')
      expect(received).toEqual(['ping'])

      await unsubscribe()
      await notifications.notify(db, 'connector_events', 'after-unsub')
      expect(received).toEqual(['ping'])

      await expect(
        notifications.listen('BAD;DROP', {
          onNotify: () => undefined,
          onReconnect: () => undefined
        })
      ).rejects.toThrow('invalid_listen_channel')
      await expect(notifications.notify(db, 'BAD;DROP', 'x')).rejects.toThrow(
        'invalid_listen_channel'
      )
    } finally {
      await db.close()
    }
  })

  it('acquires and releases leadership locally and honors an aborted signal for Postgres', async () => {
    const db = await openInMemoryCloudDatabase([])
    try {
      const leader = await acquireLeadership({
        database: db,
        key: 'connector-singleton',
        signal: new AbortController().signal
      })
      let lost = false
      void leader.lost.then(() => {
        lost = true
      })
      await leader.release()
      await leader.lost
      expect(lost).toBe(true)

      const aborted = new AbortController()
      aborted.abort(new Error('stopped'))
      await expect(
        acquireLeadership({
          databaseUrl: 'postgres://127.0.0.1:1/none',
          database: db,
          key: 'connector-singleton',
          signal: aborted.signal
        })
      ).rejects.toThrow('stopped')
    } finally {
      await db.close()
    }
  })
})
