import { Client, type ClientConfig } from 'pg'
import type { PgConnection } from './pg-dsn'

const CONNECT_TIMEOUT_MS = 2000
const IDLE_MS = 30_000

type FeedClient = {
  connect: () => Promise<unknown>
  query: (sql: string) => Promise<unknown>
  end: () => Promise<unknown>
  on: (event: 'notification' | 'error' | 'end', listener: () => void) => unknown
}

export type PgFeedOptions = {
  /** NOTIFY channel; Quibo only listens, whoever writes the database sends. */
  channel: 'tickets' | 'messages'
  connect?: (config: ClientConfig) => FeedClient
}

/** One LISTEN session, reopened by the next `follow` after a drop and closed when nobody follows. */
export function createPgFeed({ channel, connect = (config) => new Client(config) }: PgFeedOptions) {
  let revision = 0
  let current: { key: string; client: FeedClient } | null = null
  let idle: ReturnType<typeof setTimeout> | undefined

  function drop(client = current?.client): void {
    if (client && current?.client === client) {
      current = null
      void client.end().catch(() => {})
    }
  }

  async function follow(connection: PgConnection): Promise<void> {
    clearTimeout(idle)
    idle = setTimeout(() => drop(), IDLE_MS)
    idle.unref?.()
    const key = JSON.stringify(connection)
    if (current?.key === key) {
      return
    }
    drop()
    const client = connect({
      ...connection,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      keepAlive: true,
      options: '-c default_transaction_read_only=on',
      application_name: 'quibo-listen'
    })
    current = { key, client }
    client.on('notification', () => {
      revision += 1
    })
    // Without a listener a dropped session would crash the host process.
    client.on('error', () => drop(client))
    client.on('end', () => drop(client))
    try {
      await client.connect()
      await client.query(`LISTEN ${channel}`)
    } catch {
      // Polling still covers this database.
      drop(client)
    }
  }

  return {
    follow,
    /** Grows with every notification; panels reload when it moves. */
    revision: () => revision,
    stop: () => {
      clearTimeout(idle)
      drop()
    }
  }
}
