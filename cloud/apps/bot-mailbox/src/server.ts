import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { directory, replace } from './directory.js'
import { authenticate, redeem } from './enrollment.js'
import { ack, inbox, messageStatus, send, stop, summary } from './mailbox.js'
import {
  ackSeq,
  check,
  empty,
  enrollment,
  envelope,
  Fault,
  id,
  integer,
  publications
} from './protocol.js'
import type { Store } from './store.js'
import type { Limits } from './types.js'

export function config(env: NodeJS.ProcessEnv = process.env) {
  const listen = /^(127\.0\.0\.1|\[::1\]):(\d+)$/.exec(env.BOT_MAILBOX_LISTEN ?? '127.0.0.1:8789')
  check(listen, 500, 'loopback_required')
  return {
    host: listen[1] === '[::1]' ? '::1' : '127.0.0.1',
    port: integer(listen[2]!, 1, 65535),
    maxHops: integer(env.BOT_MAILBOX_MAX_HOPS ?? '4', 1, 8),
    maxVisits: integer(env.BOT_MAILBOX_MAX_VISITS_PER_BOT ?? '2', 1, 4)
  }
}

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    check(bytes <= 131072, 413, 'too_large')
    chunks.push(chunk)
  }
  if (!bytes) return {}
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 415, 'json_required')
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    ) as unknown
  } catch {
    throw new Fault(400, 'invalid_json')
  }
}

function query(url: URL, ...keys: string[]) {
  for (const key of url.searchParams.keys()) {
    check(keys.includes(key) && url.searchParams.getAll(key).length === 1)
  }
}

export function mailboxServer(s: Store, limits: Limits) {
  const waiters = new Map<() => void, string>()
  let closing = false

  function wake(deviceId?: string) {
    for (const [done, owner] of waiters) if (!deviceId || owner === deviceId) done()
  }

  function wait(res: ServerResponse, ms: number, deviceId: string) {
    return new Promise<void>((resolve) => {
      function done() {
        clearTimeout(timer)
        waiters.delete(done)
        res.off('close', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      waiters.set(done, deviceId)
      res.once('close', done)
    })
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const raw = req.url
    check(raw && raw.startsWith('/') && !raw.startsWith('//'))
    const url = new URL(raw, 'http://localhost')
    const path = url.pathname
    const method = req.method
    if (method !== 'GET') query(url)
    const input = method === 'POST' || method === 'PUT' ? await body(req) : undefined
    check(!closing, 503, 'closing')
    if (method === 'POST' && path === '/v1/enroll') return redeem(s, enrollment(input))
    const auth = () => authenticate(s, req.headers.authorization)
    if (method === 'POST' && path === '/v1/messages') {
      const message = envelope(input)
      const { receipt, notify } = s.transaction(() => send(s, auth(), message, limits))
      if (notify) wake(notify)
      return receipt
    }
    if (method === 'GET' && path === '/v1/inbox') {
      query(url, 'wait', 'afterStopSeq')
      const until = Date.now() + integer(url.searchParams.get('wait') ?? '0', 0, 30) * 1000
      const cursor = integer(
        url.searchParams.get('afterStopSeq') ?? '0',
        0,
        Number.MAX_SAFE_INTEGER
      )
      let revision: number | undefined
      while (!closing && !res.destroyed) {
        const { deviceId, result } = s.transaction(() => {
          const device = auth()
          return { deviceId: device.deviceId, result: inbox(s, device, cursor) }
        })
        revision ??= result.directoryRevision
        const remaining = until - Date.now()
        if (
          result.messages.length ||
          result.stoppedChains.length ||
          revision !== result.directoryRevision ||
          remaining <= 0
        )
          return result
        await wait(res, remaining, deviceId)
      }
      throw new Fault(503, 'closing')
    }
    const result = s.transaction(() => {
      const device = auth()
      if (method === 'GET' && path.startsWith('/v1/messages/')) {
        query(url, 'sourceDeviceId')
        const source = url.searchParams.get('sourceDeviceId')
        return messageStatus(
          s,
          device,
          id(path.slice('/v1/messages/'.length)),
          source === null ? null : id(source)
        )
      }
      query(url)
      if (method === 'GET' && path === '/v1/directory') return directory(s, device)
      if (method === 'PUT' && path === '/v1/publications')
        return replace(s, device, publications(input))
      if (method === 'POST' && path === '/v1/ack') return ack(s, device, ackSeq(input))
      const chain = /^\/v1\/chains\/([^/]+)(\/stop)?$/.exec(path)
      if (chain) {
        const root = id(chain[1])
        if (method === 'GET' && !chain[2]) return summary(s, root, device.deviceId)
        if (method === 'POST' && chain[2]) {
          empty(input)
          return stop(s, root, device.deviceId)
        }
      }
      throw new Fault(404, 'not_found')
    })
    if (method !== 'GET' && path !== '/v1/ack') wake()
    return result
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    try {
      const result = await route(req, res)
      res.end(JSON.stringify(result))
    } catch (error) {
      const fault = error instanceof Fault ? error : new Fault(500, 'internal_error')
      if (!req.complete) res.setHeader('Connection', 'close')
      res.statusCode = fault.status
      res.end(JSON.stringify({ error: fault.message }))
    }
  })

  // The local admin CLI commits on a separate SQLite connection.
  const version = () => s.db.prepare('PRAGMA data_version').get()!.data_version
  let last = version()
  const monitor = setInterval(() => {
    try {
      const next = version()
      if (next !== last) wake()
      last = next
    } catch {
      console.error('Mailbox volume unavailable')
    }
  }, 500).unref()
  const maintenance = setInterval(() => {
    try {
      s.maintain()
    } catch {
      console.error('Mailbox maintenance failed')
    }
  }, 60000).unref()
  s.maintain()
  return {
    server,
    pending: () => waiters.size,
    close: () =>
      new Promise<void>((resolve) => {
        closing = true
        clearInterval(monitor)
        clearInterval(maintenance)
        wake()
        server.close(() => {
          s.db.close()
          resolve()
        })
        server.closeAllConnections()
      })
  }
}
