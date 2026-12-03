import net from 'node:net'
import { encodeDbusMethodCall, type DbusMethodCallParams } from './dbus-method-call-encoder'
import {
  DBUS_MAX_MESSAGE_BYTES,
  DBUS_TYPE_ERROR,
  DBUS_TYPE_METHOD_RETURN,
  DBUS_TYPE_SIGNAL,
  decodeDbusMessage,
  peekDbusFrameLength,
  type DbusMessage
} from './dbus-wire-decoder'

const DEFAULT_SYSTEM_BUS_SOCKET = '/run/dbus/system_bus_socket'
const MAX_SASL_BYTES = 4096
const DEFAULT_IO_TIMEOUT_MS = 10_000

export type DbusSystemBusClient = {
  readonly ready: Promise<void>
  call(params: DbusMethodCallParams): Promise<unknown[]>
  close(): void
}

export class DbusCallError extends Error {
  readonly dbusName: string
  constructor(dbusName: string, detail?: string) {
    super(detail ? `${dbusName}: ${detail}` : dbusName)
    this.name = 'DbusCallError'
    this.dbusName = dbusName
  }
}

const decodeDbusAddressValue = (raw: string): string =>
  raw.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) =>
    Buffer.from(seq.replaceAll('%', ''), 'hex').toString('utf8')
  )

export function resolveSystemBusSocketPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const address = env.DBUS_SYSTEM_BUS_ADDRESS?.trim()
  if (!address) {
    return [DEFAULT_SYSTEM_BUS_SOCKET]
  }
  const paths: string[] = []
  for (const entry of address.split(';')) {
    if (!entry.startsWith('unix:')) {
      continue
    }
    for (const pair of entry.slice(5).split(',')) {
      if (pair.startsWith('path=')) {
        const decoded = decodeDbusAddressValue(pair.slice(5))
        if (decoded.length > 0) {
          paths.push(decoded)
          break
        }
      } else if (pair.startsWith('abstract=')) {
        const decoded = decodeDbusAddressValue(pair.slice(9))
        if (decoded.length > 0) {
          paths.push(`\0${decoded}`)
          break
        }
      }
    }
  }
  return paths
}

export function connectSystemBus(options: {
  socketPath: string
  uid?: number
  timeoutMs?: number
  onSignal: (message: DbusMessage) => void
  onClose: (error?: Error) => void
}): DbusSystemBusClient {
  const uid = options.uid ?? process.getuid?.() ?? 0
  const timeoutMs = options.timeoutMs ?? DEFAULT_IO_TIMEOUT_MS
  const socket = net.createConnection({ path: options.socketPath })
  socket.unref()
  let authenticated = false
  let closed = false
  let nextSerial = 1
  let skipRemaining = 0
  let pending: Buffer = Buffer.alloc(0)
  const inFlight = new Map<
    number,
    {
      resolve: (b: unknown[]) => void
      reject: (e: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  let resolveReady!: () => void
  let rejectReady!: (error: Error) => void
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  ready.catch(() => {})

  const teardown = (error?: Error, notifyClose = true): void => {
    if (closed) {
      return
    }
    closed = true
    clearTimeout(handshakeTimer)
    const reason = error ?? new Error('D-Bus connection closed')
    if (!authenticated) {
      rejectReady(reason)
    }
    for (const waiter of inFlight.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(reason)
    }
    inFlight.clear()
    skipRemaining = 0
    pending = Buffer.alloc(0)
    socket.destroy()
    if (notifyClose) {
      options.onClose(error)
    }
  }

  const handshakeTimer = setTimeout(
    () => teardown(new Error('D-Bus SASL handshake timed out')),
    timeoutMs
  )
  handshakeTimer.unref?.()

  const dispatchMessage = (message: DbusMessage): void => {
    if (message.type === DBUS_TYPE_SIGNAL) {
      options.onSignal(message)
      return
    }
    const waiter = message.replySerial !== undefined ? inFlight.get(message.replySerial) : undefined
    if (!waiter || message.replySerial === undefined) {
      return
    }
    inFlight.delete(message.replySerial)
    clearTimeout(waiter.timer)
    if (message.type === DBUS_TYPE_ERROR) {
      const detail = typeof message.body[0] === 'string' ? message.body[0] : undefined
      waiter.reject(
        new DbusCallError(message.errorName ?? 'org.freedesktop.DBus.Error.Failed', detail)
      )
    } else if (message.type === DBUS_TYPE_METHOD_RETURN) {
      waiter.resolve(message.body)
    } else {
      waiter.reject(new Error(`Unexpected D-Bus reply type: ${message.type}`))
    }
  }

  socket.on('connect', () => {
    const hexUid = Buffer.from(String(uid), 'ascii').toString('hex')
    socket.write(`\0AUTH EXTERNAL ${hexUid}\r\n`, 'ascii')
  })
  socket.on('data', (chunk: Buffer) => {
    if (closed) {
      return
    }
    let incoming = chunk
    if (skipRemaining > 0) {
      if (incoming.length <= skipRemaining) {
        skipRemaining -= incoming.length
        return
      }
      incoming = incoming.subarray(skipRemaining)
      skipRemaining = 0
    }
    pending = pending.length === 0 ? incoming : Buffer.concat([pending, incoming])
    try {
      if (!authenticated) {
        const crlf = pending.indexOf('\r\n')
        if (crlf === -1) {
          if (pending.length > MAX_SASL_BYTES) {
            teardown(new Error('D-Bus SASL reply too large'))
          }
          return
        }
        const line = pending.toString('ascii', 0, crlf)
        if (!line.startsWith('OK ')) {
          teardown(new Error(`D-Bus SASL EXTERNAL rejected: ${line}`))
          return
        }
        authenticated = true
        clearTimeout(handshakeTimer)
        pending = pending.subarray(crlf + 2)
        socket.write('BEGIN\r\n', 'ascii')
        resolveReady()
      }
      let offset = 0
      while (offset < pending.length) {
        const frameLen = peekDbusFrameLength(pending, offset)
        if (frameLen === null) {
          break
        }
        if (frameLen > DBUS_MAX_MESSAGE_BYTES) {
          const remaining = pending.length - offset
          if (remaining < frameLen) {
            skipRemaining = frameLen - remaining
            offset = pending.length
            break
          }
          offset += frameLen
          continue
        }
        const decoded = decodeDbusMessage(pending, offset)
        if (!decoded) {
          break
        }
        offset += decoded.bytesRead
        dispatchMessage(decoded.message)
        if (closed) {
          return
        }
      }
      pending = offset === pending.length ? Buffer.alloc(0) : pending.subarray(offset)
    } catch (error) {
      teardown(error instanceof Error ? error : new Error(String(error)))
    }
  })
  socket.on('error', (error) => teardown(error))
  socket.on('close', () => teardown(undefined))

  return {
    ready,
    call: (params) => {
      if (closed || !authenticated) {
        return Promise.reject(
          new Error(closed ? 'D-Bus connection closed' : 'D-Bus connection not authenticated')
        )
      }
      const serial = nextSerial
      nextSerial = (nextSerial % 0xffffffff) + 1
      const frame = encodeDbusMethodCall(serial, params)
      return new Promise<unknown[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (inFlight.delete(serial)) {
            reject(new Error(`D-Bus call ${params.member} timed out`))
          }
        }, timeoutMs)
        timer.unref?.()
        inFlight.set(serial, { resolve, reject, timer })
        socket.write(frame)
      })
    },
    close: () => teardown(undefined, false)
  }
}
