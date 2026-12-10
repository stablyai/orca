import { connect, type Socket } from 'node:net'
import { stat } from 'node:fs/promises'
import { encodeDbusMessage } from './dbus-wire'
import { dbusMessageLength, decodeDbusMessage } from './dbus-wire-reader'
import { DBUS_NO_AUTO_START, type DbusMessage } from './dbus-wire-types'

export class DbusError extends Error {
  constructor(
    readonly errorName: string,
    message: string
  ) {
    super(message)
  }
}

export type DbusCall = {
  destination: string
  path: string
  interface: string
  member: string
  signature?: string
  body?: unknown[]
  timeoutMs?: number
  noAutoStart?: boolean
}

type PendingCall = {
  resolve: (body: unknown[]) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const NO_SESSION_BUS_ADDRESSES = ['', 'autolaunch:', 'disabled:', 'none:']
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024

// Address escapes are bytes, so a multi-byte UTF-8 path decodes as a whole.
function unescapeAddressValue(value: string): string {
  // Split on escapes so unescaped runs (including emoji surrogate pairs) encode as whole strings.
  const parts = value
    .split(/(%[0-9a-fA-F]{2})/)
    .map((part) =>
      /^%[0-9a-fA-F]{2}$/.test(part)
        ? Buffer.from([Number.parseInt(part.slice(1), 16)])
        : Buffer.from(part, 'utf8')
    )
  return Buffer.concat(parts).toString('utf8')
}

async function isSocket(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isSocket(),
    () => false
  )
}

/** Candidate unix sockets for the session bus, in address order; abstract sockets get Node's leading NUL. */
async function sessionBusSocketPaths(env: NodeJS.ProcessEnv): Promise<string[]> {
  const address = env.DBUS_SESSION_BUS_ADDRESS ?? ''
  const paths: string[] = []
  for (const entry of address.split(';')) {
    const [transport, params = ''] = entry.split(/:(.*)/s, 2)
    if (transport !== 'unix') {
      continue
    }
    const values = new Map(
      params.split(',').map((pair) => {
        const at = pair.indexOf('=')
        return [pair.slice(0, at), unescapeAddressValue(pair.slice(at + 1))] as const
      })
    )
    const path = values.get('path')
    // A listed socket that is gone falls through to the next address.
    if (path && (await isSocket(path))) {
      paths.push(path)
    }
    const abstract = values.get('abstract')
    if (abstract) {
      paths.push(`\0${abstract}`)
    }
  }
  // Chromium sets `disabled:` in its own env; agent CLIs reach $XDG_RUNTIME_DIR/bus the same way.
  if (NO_SESSION_BUS_ADDRESSES.includes(address)) {
    const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`
    const bus = `${runtimeDir}/bus`
    if (await isSocket(bus)) {
      paths.push(bus)
    }
  }
  return paths
}

/** Connects to the first reachable session-bus address before `deadline` (ms since epoch), or returns null. */
export async function openSessionBus(
  deadline: number,
  env: NodeJS.ProcessEnv = process.env
): Promise<DbusSessionConnection | null> {
  let timer: NodeJS.Timeout | undefined
  // stat on an unresponsive mount must not outlast the deadline either.
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()))
  })
  const connect = async (): Promise<DbusSessionConnection | null> => {
    for (const path of await sessionBusSocketPaths(env)) {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        return null
      }
      try {
        return await DbusSessionConnection.open(path, remainingMs)
      } catch {
        /* try the next address */
      }
    }
    return null
  }
  const attempt = connect()
  try {
    const connection = await Promise.race([attempt, expired])
    if (!connection) {
      // A connection that lands after the deadline is closed rather than leaked.
      void attempt.then((late) => late?.close())
    }
    return connection
  } finally {
    clearTimeout(timer)
  }
}

/** One private session-bus connection; Secret Service sessions live only as long as it does. */
export class DbusSessionConnection {
  private buffered: Buffer = Buffer.alloc(0)
  private nextSerial = 1
  private readonly pending = new Map<number, PendingCall>()
  private readonly signalListeners = new Set<(message: DbusMessage) => void>()
  private closedError: Error | null = null

  private constructor(private readonly socket: Socket) {
    socket.on('data', (chunk) => this.onData(chunk))
    socket.on('error', (error) => this.fail(error))
    socket.on('close', () => this.fail(new Error('D-Bus connection closed')))
  }

  static async open(socketPath: string, timeoutMs: number): Promise<DbusSessionConnection> {
    const socket = connect({ path: socketPath })
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('D-Bus connect timed out')), timeoutMs)
        let handshake = ''
        const onError = (error: Error): void => {
          clearTimeout(timer)
          socket.off('close', onClose)
          reject(error)
        }
        const onClose = (): void =>
          onError(new Error('D-Bus connection closed during authentication'))
        socket.once('error', onError)
        socket.once('close', onClose)
        socket.once('connect', () => {
          const uid = String(process.getuid?.() ?? '')
          socket.write(`\0AUTH EXTERNAL ${Buffer.from(uid).toString('hex')}\r\n`)
        })
        const onData = (chunk: Buffer): void => {
          handshake += chunk.toString('latin1')
          if (!handshake.includes('\r\n')) {
            return
          }
          socket.off('data', onData)
          socket.off('error', onError)
          socket.off('close', onClose)
          clearTimeout(timer)
          if (!handshake.startsWith('OK ')) {
            reject(new Error('D-Bus authentication rejected'))
            return
          }
          socket.write('BEGIN\r\n')
          resolve()
        }
        socket.on('data', onData)
      })
    } catch (error) {
      socket.destroy()
      throw error
    }
    const connection = new DbusSessionConnection(socket)
    try {
      await connection.call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member: 'Hello',
        timeoutMs
      })
    } catch (error) {
      connection.close()
      throw error
    }
    return connection
  }

  call(call: DbusCall): Promise<unknown[]> {
    if (this.closedError) {
      return Promise.reject(this.closedError)
    }
    const serial = this.nextSerial++
    let message: Buffer
    try {
      message = encodeDbusMessage({
        type: 1,
        flags: call.noAutoStart ? DBUS_NO_AUTO_START : 0,
        serial,
        destination: call.destination,
        path: call.path,
        interface: call.interface,
        member: call.member,
        signature: call.signature ?? '',
        body: call.body ?? []
      })
    } catch (error) {
      return Promise.reject(error)
    }
    return new Promise<unknown[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(serial)
        reject(new DbusError('org.freedesktop.DBus.Error.NoReply', `${call.member} timed out`))
      }, call.timeoutMs ?? 5_000)
      this.pending.set(serial, { resolve, reject, timer })
      this.socket.write(message)
    })
  }

  onSignal(listener: (message: DbusMessage) => void): () => void {
    this.signalListeners.add(listener)
    return () => this.signalListeners.delete(listener)
  }

  close(): void {
    this.fail(new Error('D-Bus connection closed'))
    this.socket.destroy()
  }

  private onData(chunk: Buffer): void {
    this.buffered = this.buffered.length ? Buffer.concat([this.buffered, chunk]) : chunk
    for (;;) {
      const length = dbusMessageLength(this.buffered)
      if (length === null || this.buffered.length < length) {
        if (length !== null && length > MAX_MESSAGE_BYTES) {
          this.close()
        }
        return
      }
      const frame = this.buffered.subarray(0, length)
      this.buffered = this.buffered.subarray(length)
      let message: DbusMessage
      try {
        message = decodeDbusMessage(frame)
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)))
        this.socket.destroy()
        return
      }
      this.dispatch(message)
    }
  }

  private dispatch(message: DbusMessage): void {
    if (message.type === 4) {
      for (const listener of this.signalListeners) {
        listener(message)
      }
      return
    }
    // Only method returns and errors answer a pending call.
    if (message.type !== 2 && message.type !== 3) {
      return
    }
    const pending =
      message.replySerial === undefined ? undefined : this.pending.get(message.replySerial)
    if (!pending || message.replySerial === undefined) {
      return
    }
    this.pending.delete(message.replySerial)
    clearTimeout(pending.timer)
    if (message.type === 3) {
      const detail = typeof message.body[0] === 'string' ? message.body[0] : ''
      pending.reject(
        new DbusError(message.errorName ?? 'org.freedesktop.DBus.Error.Failed', detail)
      )
    } else {
      pending.resolve(message.body)
    }
  }

  private fail(error: Error): void {
    if (this.closedError) {
      return
    }
    this.closedError = error
    for (const [serial, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(serial)
    }
  }
}
