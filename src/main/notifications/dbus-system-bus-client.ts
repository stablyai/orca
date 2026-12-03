import net from 'node:net'
import {
  DBUS_MAX_MESSAGE_BYTES,
  DBUS_TYPE_ERROR,
  DBUS_TYPE_METHOD_CALL,
  DBUS_TYPE_METHOD_RETURN,
  DBUS_TYPE_SIGNAL,
  decodeDbusMessage,
  type DbusMessage
} from './dbus-wire-decoder'

const DEFAULT_SYSTEM_BUS_SOCKET = '/run/dbus/system_bus_socket'
const MAX_SASL_BYTES = 4096
const DEFAULT_IO_TIMEOUT_MS = 10_000
const ZERO_PAD = Buffer.alloc(8)
const NUL_BYTE = Buffer.from([0])

export type DbusMethodCallParams = {
  destination: string
  path: string
  iface: string
  member: string
  signature?: '' | 's' | 'ss' | 'u'
  args?: readonly (string | number)[]
}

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

function createWriter() {
  const chunks: Buffer[] = []
  let length = 0
  const push = (buf: Buffer): void => {
    if (buf.length > 0) {
      chunks.push(buf)
      length += buf.length
    }
  }
  const align = (n: number): void => push(ZERO_PAD.subarray(0, (n - (length % n)) % n))
  const u32 = (value: number): void => {
    align(4)
    const buf = Buffer.allocUnsafe(4)
    buf.writeUInt32LE(value >>> 0, 0)
    push(buf)
  }
  const str = (value: string): void => {
    const encoded = Buffer.from(value, 'utf8')
    u32(encoded.length)
    push(encoded)
    push(NUL_BYTE)
  }
  const sig = (value: string): void => {
    const encoded = Buffer.from(value, 'ascii')
    push(Buffer.from([encoded.length & 0xff]))
    push(encoded)
    push(NUL_BYTE)
  }
  return { align, u32, str, sig, push, done: (): Buffer => Buffer.concat(chunks, length) }
}

export function encodeDbusMethodCall(serial: number, params: DbusMethodCallParams): Buffer {
  const signature = params.signature ?? ''
  const args = params.args ?? []
  const bodyW = createWriter()
  for (let i = 0; i < signature.length; i += 1) {
    if (signature[i] === 's') {
      bodyW.str(String(args[i]))
    } else if (signature[i] === 'u') {
      bodyW.u32(Number(args[i]))
    } else {
      throw new Error(`Unsupported D-Bus call argument type: ${signature[i]}`)
    }
  }
  const body = bodyW.done()
  const fieldsW = createWriter()
  const entries: readonly (readonly [number, 'o' | 's' | 'g', string])[] = [
    [1, 'o', params.path],
    [2, 's', params.iface],
    [3, 's', params.member],
    [6, 's', params.destination],
    ...(signature.length > 0 ? ([[8, 'g', signature]] as const) : [])
  ]
  for (const [code, typeSig, value] of entries) {
    fieldsW.align(8)
    fieldsW.push(Buffer.from([code]))
    fieldsW.sig(typeSig)
    fieldsW[typeSig === 'g' ? 'sig' : 'str'](value)
  }
  const fields = fieldsW.done()
  const frameW = createWriter()
  frameW.push(Buffer.from([0x6c, DBUS_TYPE_METHOD_CALL, 0, 1]))
  frameW.u32(body.length)
  frameW.u32(serial)
  frameW.u32(fields.length)
  frameW.push(fields)
  frameW.align(8)
  frameW.push(body)
  return frameW.done()
}

const decodeDbusAddressValue = (raw: string): string =>
  raw.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) =>
    Buffer.from(seq.replaceAll('%', ''), 'hex').toString('utf8')
  )

export function resolveSystemBusSocketPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const address = env.DBUS_SYSTEM_BUS_ADDRESS?.trim()
  if (!address) {
    return DEFAULT_SYSTEM_BUS_SOCKET
  }
  for (const entry of address.split(';')) {
    if (!entry.startsWith('unix:')) {
      continue
    }
    for (const pair of entry.slice(5).split(',')) {
      const decoded = pair.startsWith('path=') ? decodeDbusAddressValue(pair.slice(5)) : ''
      if (decoded.length > 0) {
        return decoded
      }
    }
  }
  return null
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
  let pending: Buffer = Buffer.alloc(0)
  const inFlight = new Map<
    number,
    {
      resolve: (body: unknown[]) => void
      reject: (error: Error) => void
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
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])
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
      if (pending.length > DBUS_MAX_MESSAGE_BYTES * 4) {
        teardown(new Error('D-Bus receive buffer exceeded limit'))
        return
      }
      let offset = 0
      while (offset < pending.length) {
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
      if (pending.length > DBUS_MAX_MESSAGE_BYTES) {
        teardown(new Error('D-Bus receive buffer exceeded limit'))
      }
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
