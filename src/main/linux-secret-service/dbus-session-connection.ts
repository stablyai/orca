import { connect, type Socket } from 'node:net'
import { encodeDbusMessage } from './dbus-wire'
import { dbusMessageLength, decodeDbusMessage } from './dbus-wire-reader'
import { DBUS_NO_AUTO_START, dbusString, type DbusMessage } from './dbus-wire-types'
import { sessionBusSocketPaths } from './session-bus-environment'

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
  expectedSender: string
  resolve: (body: unknown[]) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export const DBUS_DAEMON = {
  destination: 'org.freedesktop.DBus',
  path: '/org/freedesktop/DBus',
  interface: 'org.freedesktop.DBus'
} as const

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024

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
  const attempt = (async (): Promise<DbusSessionConnection | null> => {
    for (const path of await sessionBusSocketPaths(env)) {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        return null
      }
      const connection = await DbusSessionConnection.open(path, remainingMs).catch(() => null)
      if (connection) {
        return connection
      }
    }
    return null
  })()
  try {
    const connection = await Promise.race([attempt, expired])
    // A connection that lands after the deadline is closed rather than leaked.
    if (!connection) {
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
  private readonly closeListeners = new Set<(error: Error) => void>()
  private closedError: Error | null = null

  private constructor(private readonly socket: Socket) {
    socket.on('data', (chunk) => this.onData(chunk))
    socket.on('error', (error) => this.fail(error))
    socket.on('close', () => this.fail(new Error('D-Bus connection closed')))
  }

  static async open(socketPath: string, timeoutMs: number): Promise<DbusSessionConnection> {
    const deadline = Date.now() + timeoutMs
    const socket = connect({ path: socketPath })
    const connection = await new Promise<DbusSessionConnection>((resolve, reject) => {
      let handshake = ''
      const cleanup = (): void => {
        clearTimeout(timer)
        socket.off('data', onData)
        socket.off('error', onError)
        socket.off('close', onClose)
      }
      const onError = (error: Error): void => {
        cleanup()
        socket.destroy()
        reject(error)
      }
      const onClose = (): void =>
        onError(new Error('D-Bus connection closed during authentication'))
      const timer = setTimeout(
        () => onError(new Error('D-Bus connect timed out')),
        Math.max(0, deadline - Date.now())
      )
      const onData = (chunk: Buffer): void => {
        handshake += chunk.toString('latin1')
        if (!handshake.includes('\r\n')) {
          return
        }
        if (!handshake.startsWith('OK ')) {
          onError(new Error('D-Bus authentication rejected'))
          return
        }
        // Attach permanent listeners before removing handshake ones so an EPIPE on BEGIN is caught.
        const conn = new DbusSessionConnection(socket)
        cleanup()
        socket.write('BEGIN\r\n')
        resolve(conn)
      }
      socket.once('error', onError)
      socket.once('close', onClose)
      socket.once('connect', () =>
        socket.write(
          `\0AUTH EXTERNAL ${Buffer.from(String(process.getuid?.() ?? '')).toString('hex')}\r\n`
        )
      )
      socket.on('data', onData)
    })
    try {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        throw new Error('D-Bus connect timed out')
      }
      await connection.call({ ...DBUS_DAEMON, member: 'Hello', timeoutMs: remainingMs })
      return connection
    } catch (error) {
      connection.close()
      throw error
    }
  }

  /** Resolves a well-known bus name to its unique owner so replies and signals can be sender-checked. */
  async resolveOwner(
    name: string,
    options?: { noAutoStart?: boolean; timeoutMs?: number }
  ): Promise<string> {
    if (name === DBUS_DAEMON.destination || name.startsWith(':')) {
      return name
    }
    const deadline = Date.now() + (options?.timeoutMs ?? 5_000)
    const bus = (member: string, signature: string, body: unknown[]): Promise<unknown[]> => {
      const ms = deadline - Date.now()
      return ms <= 0
        ? Promise.reject(new DbusError('org.freedesktop.DBus.Error.NoReply', `${member} timed out`))
        : this.sendCall({ ...DBUS_DAEMON, member, signature, body }, DBUS_DAEMON.destination, ms)
    }
    try {
      return dbusString((await bus('GetNameOwner', 's', [name]))[0])
    } catch (error) {
      if (
        options?.noAutoStart ||
        !(error instanceof DbusError) ||
        error.errorName !== 'org.freedesktop.DBus.Error.NameHasNoOwner'
      ) {
        throw error
      }
      await bus('StartServiceByName', 'su', [name, 0])
      return dbusString((await bus('GetNameOwner', 's', [name]))[0])
    }
  }

  async call(call: DbusCall): Promise<unknown[]> {
    if (this.closedError) {
      throw this.closedError
    }
    const timeoutMs = call.timeoutMs ?? 5_000
    if (call.destination === DBUS_DAEMON.destination || call.destination.startsWith(':')) {
      return this.sendCall(call, call.destination, timeoutMs)
    }
    const deadline = Date.now() + timeoutMs
    const owner = await this.resolveOwner(call.destination, {
      noAutoStart: call.noAutoStart,
      timeoutMs
    })
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      throw new DbusError('org.freedesktop.DBus.Error.NoReply', `${call.member} timed out`)
    }
    return this.sendCall({ ...call, destination: owner }, owner, remainingMs)
  }

  private sendCall(call: DbusCall, expectedSender: string, timeoutMs: number): Promise<unknown[]> {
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
      }, timeoutMs)
      this.pending.set(serial, { expectedSender, resolve, reject, timer })
      this.socket.write(message)
    })
  }

  onSignal(listener: (message: DbusMessage) => void): () => void {
    this.signalListeners.add(listener)
    return () => this.signalListeners.delete(listener)
  }

  onClose(listener: (error: Error) => void): () => void {
    if (this.closedError) {
      listener(this.closedError)
      return () => {}
    }
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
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
    // Only method returns and errors answer a pending call, and only from the expected sender or bus daemon.
    if (message.type !== 2 && message.type !== 3) {
      return
    }
    const serial = message.replySerial
    const pending = serial === undefined ? undefined : this.pending.get(serial)
    if (
      !pending ||
      serial === undefined ||
      (message.sender !== pending.expectedSender &&
        !(message.type === 3 && message.sender === DBUS_DAEMON.destination))
    ) {
      return
    }
    this.pending.delete(serial)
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
    for (const listener of this.closeListeners) {
      listener(error)
    }
    this.closeListeners.clear()
  }
}
