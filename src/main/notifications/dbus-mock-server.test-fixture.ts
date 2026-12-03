import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  DBUS_TYPE_ERROR,
  DBUS_TYPE_METHOD_RETURN,
  decodeDbusMessage,
  type DbusMessage
} from './dbus-wire-decoder'

const ZERO_PAD = Buffer.alloc(8)
const NUL = Buffer.from([0])

export function createTestWriter(littleEndian = true) {
  const chunks: Buffer[] = []
  let length = 0
  const push = (buf: Buffer): void => {
    if (buf.length > 0) {
      chunks.push(buf)
      length += buf.length
    }
  }
  const align = (n: number): void => push(ZERO_PAD.subarray(0, (n - (length % n)) % n))
  const u8 = (v: number): void => push(Buffer.from([v & 0xff]))
  const u32 = (v: number): void => {
    align(4)
    const b = Buffer.allocUnsafe(4)
    b[littleEndian ? 'writeUInt32LE' : 'writeUInt32BE'](v >>> 0, 0)
    push(b)
  }
  const u64 = (v: bigint): void => {
    align(8)
    const b = Buffer.allocUnsafe(8)
    b[littleEndian ? 'writeBigUInt64LE' : 'writeBigUInt64BE'](v, 0)
    push(b)
  }
  const f64 = (v: number): void => {
    align(8)
    const b = Buffer.allocUnsafe(8)
    b[littleEndian ? 'writeDoubleLE' : 'writeDoubleBE'](v, 0)
    push(b)
  }
  const str = (v: string): void => {
    const raw = Buffer.from(v, 'utf8')
    u32(raw.length)
    push(raw)
    push(NUL)
  }
  const sig = (v: string): void => {
    const raw = Buffer.from(v, 'ascii')
    u8(raw.length)
    push(raw)
    push(NUL)
  }
  const struct = (writeFields: () => void): void => {
    align(8)
    writeFields()
  }
  const array = (
    elemAlign: number,
    writeItems: (w: ReturnType<typeof createTestWriter>) => void
  ): void => {
    align(4)
    const lenPos = chunks.length
    push(Buffer.allocUnsafe(4))
    align(elemAlign)
    const startLen = length
    writeItems(writer)
    const byteLen = length - startLen
    chunks[lenPos][littleEndian ? 'writeUInt32LE' : 'writeUInt32BE'](byteLen, 0)
  }
  const writer = {
    align,
    u8,
    u32,
    u64,
    f64,
    str,
    sig,
    push,
    array,
    struct,
    done: () => Buffer.concat(chunks, length)
  }
  return writer
}

export function buildDbusFrame(options: {
  littleEndian?: boolean
  type: number
  serial: number
  path?: string
  iface?: string
  member?: string
  errorName?: string
  replySerial?: number
  sender?: string
  signature?: string
  writeBody?: (w: ReturnType<typeof createTestWriter>) => void
}): Buffer {
  const le = options.littleEndian ?? true
  const bodyW = createTestWriter(le)
  options.writeBody?.(bodyW)
  const body = bodyW.done()
  const fieldsW = createTestWriter(le)
  const pushField = (code: number, typeSig: string, writeVal: () => void): void => {
    fieldsW.align(8)
    fieldsW.u8(code)
    fieldsW.sig(typeSig)
    writeVal()
  }
  if (options.path) {
    pushField(1, 'o', () => fieldsW.str(options.path!))
  }
  if (options.iface) {
    pushField(2, 's', () => fieldsW.str(options.iface!))
  }
  if (options.member) {
    pushField(3, 's', () => fieldsW.str(options.member!))
  }
  if (options.errorName) {
    pushField(4, 's', () => fieldsW.str(options.errorName!))
  }
  if (options.replySerial !== undefined) {
    pushField(5, 'u', () => fieldsW.u32(options.replySerial!))
  }
  if (options.sender) {
    pushField(7, 's', () => fieldsW.str(options.sender!))
  }
  if (options.signature) {
    pushField(8, 'g', () => fieldsW.sig(options.signature!))
  }
  const fields = fieldsW.done()
  const frameW = createTestWriter(le)
  frameW.push(Buffer.from([le ? 0x6c : 0x42, options.type, 0, 1]))
  frameW.u32(body.length)
  frameW.u32(options.serial)
  frameW.u32(fields.length)
  frameW.push(fields)
  frameW.align(8)
  frameW.push(body)
  return frameW.done()
}

export type MockDbusReply = {
  ok: (signature: string, writeBody: (w: ReturnType<typeof createTestWriter>) => void) => void
  error: (name: string, detail?: string) => void
  socket: net.Socket
}

export type MockDbusServer = {
  socketPath: string
  connectionCount: () => number
  activeConnections: () => number
  calls: DbusMessage[]
  emitSignal: (frame: Buffer) => void
  disconnectClients: () => void
  close: () => Promise<void>
}

let windowsPipeSeq = 0

export async function startMockDbusServer(
  onCall: (msg: DbusMessage, reply: MockDbusReply) => void,
  serverOptions: { stallHandshake?: boolean } = {}
): Promise<MockDbusServer> {
  const isWin = process.platform === 'win32'
  const dir = isWin ? null : mkdtempSync(path.join(os.tmpdir(), 'orca-dbus-test-'))
  const socketPath = isWin
    ? `\\\\.\\pipe\\orca-dbus-test-${process.pid}-${++windowsPipeSeq}`
    : path.join(dir!, 'system_bus_socket')
  const sockets = new Set<net.Socket>()
  const calls: DbusMessage[] = []
  let serverSerial = 100
  let totalConnections = 0

  const server = net.createServer((socket) => {
    totalConnections += 1
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    if (serverOptions.stallHandshake) {
      return
    }

    let saslStage: 'auth' | 'begin' | 'binary' = 'auth'
    let buf: Buffer = Buffer.alloc(0)

    socket.on('data', (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk])
      if (saslStage === 'auth') {
        const crlf = buf.indexOf('\r\n')
        if (crlf === -1) {
          return
        }
        const line = buf.toString('ascii', 0, crlf)
        if (!line.startsWith('\0AUTH EXTERNAL ')) {
          socket.write('REJECTED EXTERNAL\r\n', 'ascii')
          return
        }
        buf = buf.subarray(crlf + 2)
        saslStage = 'begin'
        socket.write('OK 0123456789abcdef0123456789abcdef\r\n', 'ascii')
      }
      if (saslStage === 'begin') {
        const crlf = buf.indexOf('\r\n')
        if (crlf === -1) {
          return
        }
        buf = buf.subarray(crlf + 2)
        saslStage = 'binary'
      }
      let offset = 0
      while (offset < buf.length) {
        const decoded = decodeDbusMessage(buf, offset)
        if (!decoded) {
          break
        }
        offset += decoded.bytesRead
        const msg = decoded.message
        calls.push(msg)
        onCall(msg, {
          socket,
          ok: (signature, writeBody) => {
            socket.write(
              buildDbusFrame({
                type: DBUS_TYPE_METHOD_RETURN,
                serial: ++serverSerial,
                replySerial: msg.serial,
                signature,
                writeBody
              })
            )
          },
          error: (name, detail = 'failed') => {
            socket.write(
              buildDbusFrame({
                type: DBUS_TYPE_ERROR,
                serial: ++serverSerial,
                replySerial: msg.serial,
                errorName: name,
                signature: 's',
                writeBody: (w) => w.str(detail)
              })
            )
          }
        })
      }
      buf = offset === buf.length ? Buffer.alloc(0) : buf.subarray(offset)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })

  const close = async (): Promise<void> => {
    for (const s of sockets) {
      s.destroy()
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  return {
    socketPath,
    connectionCount: () => totalConnections,
    activeConnections: () => sockets.size,
    calls,
    emitSignal: (frame: Buffer) => {
      for (const s of sockets) {
        s.write(frame)
      }
    },
    disconnectClients: () => {
      for (const s of sockets) {
        s.destroy()
      }
    },
    close
  }
}
