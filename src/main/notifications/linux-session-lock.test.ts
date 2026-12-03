import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  connectSystemBus,
  encodeDbusMethodCall,
  resolveSystemBusSocketPath
} from './dbus-system-bus-client'
import {
  DBUS_TYPE_ERROR,
  DBUS_TYPE_METHOD_CALL,
  DBUS_TYPE_METHOD_RETURN,
  DBUS_TYPE_SIGNAL,
  decodeDbusMessage,
  type DbusMessage
} from './dbus-wire-decoder'
import { createLinuxSessionLockObserver } from './linux-session-lock'

const ZERO_PAD = Buffer.alloc(8)
const NUL = Buffer.from([0])

function createTestWriter(littleEndian = true) {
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

function buildDbusFrame(options: {
  littleEndian?: boolean
  type: number
  serial: number
  path?: string
  iface?: string
  member?: string
  errorName?: string
  replySerial?: number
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

function buildPropertiesChangedSignal(options: {
  serial: number
  path: string
  ifaceName?: string
  lockedHint?: boolean
  extraProps?: boolean
  invalidated?: string[]
  littleEndian?: boolean
}): Buffer {
  return buildDbusFrame({
    littleEndian: options.littleEndian,
    type: DBUS_TYPE_SIGNAL,
    serial: options.serial,
    path: options.path,
    iface: 'org.freedesktop.DBus.Properties',
    member: 'PropertiesChanged',
    signature: 'sa{sv}as',
    writeBody: (w) => {
      w.str(options.ifaceName ?? 'org.freedesktop.login1.Session')
      w.array(8, (aw) => {
        if (options.extraProps) {
          aw.struct(() => {
            aw.str('Timestamp')
            aw.sig('t')
            aw.u64(1700000000123456n)
          })
          aw.struct(() => {
            aw.str('User')
            aw.sig('(uo)')
            aw.struct(() => {
              aw.u32(1000)
              aw.str('/org/freedesktop/login1/user/_1000')
            })
          })
          aw.struct(() => {
            aw.str('EmptySessions')
            aw.sig('a(so)')
            aw.array(8, () => {})
          })
          aw.struct(() => {
            aw.str('Scale')
            aw.sig('d')
            aw.f64(1.5)
          })
        }
        if (options.lockedHint !== undefined) {
          aw.struct(() => {
            aw.str('LockedHint')
            aw.sig('b')
            aw.u32(options.lockedHint ? 1 : 0)
          })
        }
      })
      w.array(4, (aw) => {
        for (const prop of options.invalidated ?? []) {
          aw.str(prop)
        }
      })
    }
  })
}

type MockDbusServer = {
  socketPath: string
  connectionCount: () => number
  calls: DbusMessage[]
  emitSignal: (frame: Buffer) => void
  disconnectClients: () => void
  close: () => Promise<void>
}

const cleanupFns: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (cleanupFns.length > 0) {
    await cleanupFns.pop()?.()
  }
})

async function startMockDbusServer(
  onCall: (
    msg: DbusMessage,
    reply: {
      ok: (signature: string, writeBody: (w: ReturnType<typeof createTestWriter>) => void) => void
      error: (name: string, detail?: string) => void
      socket: net.Socket
    }
  ) => void,
  serverOptions: { stallHandshake?: boolean } = {}
): Promise<MockDbusServer> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-dbus-test-'))
  const socketPath = path.join(dir, 'system_bus_socket')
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
    rmSync(dir, { recursive: true, force: true })
  }
  cleanupFns.push(close)

  return {
    socketPath,
    connectionCount: () => totalConnections,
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

describe('resolveSystemBusSocketPath', () => {
  it('defaults to /run/dbus/system_bus_socket when unset or blank', () => {
    expect(resolveSystemBusSocketPath({})).toBe('/run/dbus/system_bus_socket')
    expect(resolveSystemBusSocketPath({ DBUS_SYSTEM_BUS_ADDRESS: '   ' })).toBe(
      '/run/dbus/system_bus_socket'
    )
  })

  it('parses unix:path entries with percent-decoding and returns null for disabled:', () => {
    expect(resolveSystemBusSocketPath({ DBUS_SYSTEM_BUS_ADDRESS: 'disabled:' })).toBeNull()
    expect(
      resolveSystemBusSocketPath({
        DBUS_SYSTEM_BUS_ADDRESS: 'unix:abstract=/tmp/skip;unix:path=/tmp/my%20bus.sock,guid=abc'
      })
    ).toBe('/tmp/my bus.sock')
  })
})

describe('D-Bus wire codec', () => {
  it('round-trips METHOD_CALL frames and decodes complex signals in little and big endian', () => {
    const callBuf = encodeDbusMethodCall(7, {
      destination: 'org.freedesktop.login1',
      path: '/org/freedesktop/login1',
      iface: 'org.freedesktop.login1.Manager',
      member: 'GetUser',
      signature: 'u',
      args: [1000]
    })
    const decodedCall = decodeDbusMessage(callBuf)
    expect(decodedCall?.bytesRead).toBe(callBuf.length)
    expect(decodedCall?.message).toEqual({
      type: DBUS_TYPE_METHOD_CALL,
      serial: 7,
      path: '/org/freedesktop/login1',
      iface: 'org.freedesktop.login1.Manager',
      member: 'GetUser',
      signature: 'u',
      body: [1000]
    })

    for (const littleEndian of [true, false]) {
      const sigBuf = buildPropertiesChangedSignal({
        serial: 42,
        path: '/org/freedesktop/login1/session/_34',
        lockedHint: true,
        extraProps: true,
        invalidated: ['IdleHint'],
        littleEndian
      })
      // Verify incomplete buffer returns null before full frame decodes cleanly.
      expect(decodeDbusMessage(sigBuf.subarray(0, -1))).toBeNull()
      const decoded = decodeDbusMessage(sigBuf)
      expect(decoded?.bytesRead).toBe(sigBuf.length)
      expect(decoded?.message.type).toBe(DBUS_TYPE_SIGNAL)
      expect(decoded?.message.body[0]).toBe('org.freedesktop.login1.Session')
      const props = decoded?.message.body[1]
      expect(props).toBeInstanceOf(Map)
      if (!(props instanceof Map)) {
        throw new Error('Expected decoded a{sv} properties map')
      }
      expect(props.get('Timestamp')).toBe(1700000000123456n)
      expect(props.get('User')).toEqual([1000, '/org/freedesktop/login1/user/_1000'])
      expect(props.get('EmptySessions')).toEqual([])
      expect(props.get('Scale')).toBe(1.5)
      expect(props.get('LockedHint')).toBe(true)
      expect(decoded?.message.body[2]).toEqual(['IdleHint'])
    }
  })

  it('rejects malformed endianness, version, boolean, trailing body, and excessive nesting', () => {
    const valid = encodeDbusMethodCall(1, {
      destination: 'org.freedesktop.DBus',
      path: '/org/freedesktop/DBus',
      iface: 'org.freedesktop.DBus',
      member: 'Hello'
    })
    const badEndian = Buffer.from(valid)
    badEndian[0] = 0x58
    expect(() => decodeDbusMessage(badEndian)).toThrow('Invalid D-Bus message header')

    const badVersion = Buffer.from(valid)
    badVersion[3] = 2
    expect(() => decodeDbusMessage(badVersion)).toThrow('Invalid D-Bus message header')

    const badBool = buildDbusFrame({
      type: DBUS_TYPE_METHOD_RETURN,
      serial: 2,
      replySerial: 1,
      signature: 'b',
      writeBody: (w) => w.u32(2)
    })
    expect(() => decodeDbusMessage(badBool)).toThrow('Invalid D-Bus boolean: 2')

    const trailingBody = buildDbusFrame({
      type: DBUS_TYPE_METHOD_RETURN,
      serial: 4,
      replySerial: 1,
      signature: 'y',
      writeBody: (w) => {
        w.u8(1)
        w.u8(2)
      }
    })
    expect(() => decodeDbusMessage(trailingBody)).toThrow('Malformed D-Bus message body length')

    const deepSig = `${'a'.repeat(70)}y`
    const deepFrame = buildDbusFrame({
      type: DBUS_TYPE_METHOD_RETURN,
      serial: 3,
      replySerial: 1,
      signature: deepSig,
      writeBody: (w) => w.u32(0)
    })
    expect(() => decodeDbusMessage(deepFrame)).toThrow('D-Bus signature nesting limit exceeded')
  })
})

const TEST_SESSION_PATH = '/org/freedesktop/login1/session/_34'

function startLogin1Server(
  options: {
    getLockedHint?: () => boolean
    onGetLockedHint?: (reply: Parameters<Parameters<typeof startMockDbusServer>[0]>[1]) => void
    onGetSession?: (reply: Parameters<Parameters<typeof startMockDbusServer>[0]>[1]) => void
    onGetUser?: (reply: Parameters<Parameters<typeof startMockDbusServer>[0]>[1]) => void
  } = {}
): Promise<MockDbusServer> {
  return startMockDbusServer((msg, reply) => {
    if (msg.member === 'Hello') {
      reply.ok('s', (w) => w.str(':1.99'))
    } else if (msg.member === 'GetSession') {
      if (options.onGetSession) {
        options.onGetSession(reply)
      } else {
        reply.ok('o', (w) => w.str(TEST_SESSION_PATH))
      }
    } else if (msg.member === 'GetUser') {
      options.onGetUser?.(reply)
    } else if (msg.member === 'AddMatch') {
      reply.ok('', () => {})
    } else if (msg.member === 'Get' && msg.body[1] === 'LockedHint') {
      if (options.onGetLockedHint) {
        options.onGetLockedHint(reply)
      } else {
        reply.ok('v', (w) => {
          w.sig('b')
          w.u32(options.getLockedHint?.() ? 1 : 0)
        })
      }
    }
  })
}

describe('createLinuxSessionLockObserver over real Unix domain socket', () => {
  it('installs AddMatch before initial Properties.Get and tracks LockedHint transitions', async () => {
    let lockedHint = false
    const server = await startLogin1Server({ getLockedHint: () => lockedHint })

    const observer = createLinuxSessionLockObserver({
      platform: 'linux',
      env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${server.socketPath}` },
      uid: 1000
    })
    const events: boolean[] = []
    const unsub1 = observer.subscribe((locked) => events.push(locked))
    const unsub2 = observer.subscribe(() => {})
    cleanupFns.push(() => {
      unsub1()
      unsub2()
    })

    await vi.waitFor(() => {
      expect(server.calls.map((c) => c.member)).toEqual(['Hello', 'GetSession', 'AddMatch', 'Get'])
    })
    expect(server.connectionCount()).toBe(1)
    expect(observer.isLocked()).toBe(false)

    // Unrelated interface / path signals are ignored.
    server.emitSignal(
      buildPropertiesChangedSignal({
        serial: 200,
        path: TEST_SESSION_PATH,
        ifaceName: 'org.freedesktop.login1.Seat',
        lockedHint: true
      })
    )
    server.emitSignal(
      buildPropertiesChangedSignal({
        serial: 201,
        path: '/org/freedesktop/login1/session/_99',
        lockedHint: true
      })
    )

    // Real lock -> duplicate lock (deduped) -> unlock.
    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 202, path: TEST_SESSION_PATH, lockedHint: true })
    )
    await vi.waitFor(() => expect(observer.isLocked()).toBe(true))
    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 203, path: TEST_SESSION_PATH, lockedHint: true })
    )
    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 204, path: TEST_SESSION_PATH, lockedHint: false })
    )
    await vi.waitFor(() => expect(observer.isLocked()).toBe(false))
    expect(events).toEqual([true, false])

    // Invalidated property triggers re-query of LockedHint.
    lockedHint = true
    server.emitSignal(
      buildPropertiesChangedSignal({
        serial: 205,
        path: TEST_SESSION_PATH,
        invalidated: ['LockedHint']
      })
    )
    await vi.waitFor(() => expect(observer.isLocked()).toBe(true))
    expect(events).toEqual([true, false, true])

    // Unsubscribing first keeps socket alive; unsubscribing last resets locked to false.
    unsub1()
    expect(observer.isLocked()).toBe(true)
    unsub2()
    expect(observer.isLocked()).toBe(false)
  })

  it('ref-counts duplicate subscriptions of the same callback without leaking sockets', async () => {
    const server = await startLogin1Server()
    const observer = createLinuxSessionLockObserver({
      platform: 'linux',
      env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${server.socketPath}` },
      uid: 1000
    })
    const events: boolean[] = []
    const sharedListener = (locked: boolean): void => {
      events.push(locked)
    }
    const unsub1 = observer.subscribe(sharedListener)
    const unsub2 = observer.subscribe(sharedListener)
    cleanupFns.push(() => {
      unsub1()
      unsub2()
    })

    await vi.waitFor(() => {
      expect(server.calls.map((c) => c.member)).toEqual(['Hello', 'GetSession', 'AddMatch', 'Get'])
    })
    expect(server.connectionCount()).toBe(1)

    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 250, path: TEST_SESSION_PATH, lockedHint: true })
    )
    await vi.waitFor(() => expect(events).toEqual([true, true]))

    // Unsubscribing the first handle (even twice) must keep the second handle and socket alive.
    unsub1()
    unsub1()
    expect(observer.isLocked()).toBe(true)

    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 251, path: TEST_SESSION_PATH, lockedHint: false })
    )
    await vi.waitFor(() => expect(events).toEqual([true, true, false]))
    expect(server.connectionCount()).toBe(1)

    unsub2()
    expect(observer.isLocked()).toBe(false)
  })

  it('falls back from XDG_SESSION_ID to GetSession("auto") to GetUser(uid).Display', async () => {
    const displayPath = '/org/freedesktop/login1/session/_34'
    const server = await startMockDbusServer((msg, reply) => {
      if (msg.member === 'Hello') {
        reply.ok('s', (w) => w.str(':1.10'))
      } else if (msg.member === 'GetSession') {
        reply.error('org.freedesktop.login1.NoSuchSession', 'No session')
      } else if (msg.member === 'GetUser') {
        reply.ok('o', (w) => w.str('/org/freedesktop/login1/user/_1000'))
      } else if (msg.member === 'Get' && msg.body[1] === 'Display') {
        reply.ok('v', (w) => {
          w.sig('(so)')
          w.struct(() => {
            w.str('4')
            w.str(displayPath)
          })
        })
      } else if (msg.member === 'AddMatch') {
        reply.ok('', () => {})
      } else if (msg.member === 'Get' && msg.body[1] === 'LockedHint') {
        reply.ok('v', (w) => {
          w.sig('b')
          w.u32(1)
        })
      }
    })

    const observer = createLinuxSessionLockObserver({
      platform: 'linux',
      env: {
        DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${server.socketPath}`,
        XDG_SESSION_ID: 'stale-99'
      },
      uid: 1000
    })
    const events: boolean[] = []
    const unsub = observer.subscribe((locked) => events.push(locked))
    cleanupFns.push(unsub)

    await vi.waitFor(() => expect(observer.isLocked()).toBe(true))
    expect(events).toEqual([true])
    expect(server.calls.map((c) => `${c.member}:${c.body.join(',')}`)).toEqual([
      'Hello:',
      'GetSession:stale-99',
      'GetSession:auto',
      'GetUser:1000',
      'Get:org.freedesktop.login1.User,Display',
      `AddMatch:type='signal',sender='org.freedesktop.login1',interface='org.freedesktop.DBus.Properties',member='PropertiesChanged',path='${displayPath}',arg0='org.freedesktop.login1.Session'`,
      'Get:org.freedesktop.login1.Session,LockedHint'
    ])
  })

  it('does not let a stale in-flight initial Get overwrite a newer PropertiesChanged signal', async () => {
    let releaseInitialGet: (() => void) | null = null
    let getCalls = 0
    const server = await startLogin1Server({
      onGetLockedHint: (reply) => {
        getCalls += 1
        if (getCalls === 1) {
          releaseInitialGet = () =>
            reply.ok('v', (w) => {
              w.sig('b')
              w.u32(0)
            })
        }
      }
    })

    const observer = createLinuxSessionLockObserver({
      platform: 'linux',
      env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${server.socketPath}` },
      uid: 1000
    })
    const events: boolean[] = []
    cleanupFns.push(observer.subscribe((locked) => events.push(locked)))

    await vi.waitFor(() => expect(releaseInitialGet).not.toBeNull())
    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 300, path: TEST_SESSION_PATH, lockedHint: true })
    )
    await vi.waitFor(() => expect(observer.isLocked()).toBe(true))

    // Release the stale initial Get returning false, followed by an invalidated signal on the same
    // ordered Unix stream; waiting for the follow-up Get proves the delayed reply was processed.
    releaseInitialGet!()
    server.emitSignal(
      buildPropertiesChangedSignal({
        serial: 301,
        path: TEST_SESSION_PATH,
        invalidated: ['LockedHint']
      })
    )
    await vi.waitFor(() => expect(getCalls).toBe(2))
    expect(observer.isLocked()).toBe(true)
    expect(events).toEqual([true])
  })

  it('fails open on unexpected disconnect and reconnects across transient logind restarts', async () => {
    let initialHint = false
    let transientLogindOutages = 0
    const server = await startLogin1Server({
      getLockedHint: () => initialHint,
      onGetSession: (reply) => {
        if (transientLogindOutages > 0) {
          transientLogindOutages -= 1
          reply.error('org.freedesktop.DBus.Error.ServiceUnknown', 'logind restarting')
          return
        }
        reply.ok('o', (w) => w.str(TEST_SESSION_PATH))
      },
      onGetUser: (reply) => reply.error('org.freedesktop.DBus.Error.ServiceUnknown', 'restarting')
    })

    const observer = createLinuxSessionLockObserver({
      platform: 'linux',
      env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${server.socketPath}` },
      uid: 1000,
      reconnectDelaysMs: [10, 20]
    })
    const events: boolean[] = []
    cleanupFns.push(observer.subscribe((locked) => events.push(locked)))

    await vi.waitFor(() => expect(server.calls.filter((c) => c.member === 'Get').length).toBe(1))
    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 400, path: TEST_SESSION_PATH, lockedHint: true })
    )
    await vi.waitFor(() => expect(observer.isLocked()).toBe(true))

    // Disconnect while locked -> fail open, survive transient ServiceUnknown on retry #1, recover on #2.
    initialHint = true
    transientLogindOutages = 1
    server.disconnectClients()
    await vi.waitFor(() => expect(events).toEqual([true, false, true]))
    expect(server.connectionCount()).toBe(3)
    expect(observer.isLocked()).toBe(true)
  })

  it('rejects injected session paths, disabled bus, missing socket, and non-Linux platforms', async () => {
    const server = await startLogin1Server({
      onGetSession: (reply) =>
        reply.ok('o', (w) => w.str("/org/freedesktop/login1/session/bad',eavesdrop='true")),
      onGetUser: (reply) => reply.error('org.freedesktop.DBus.Error.ServiceUnknown', 'no logind')
    })

    const injectedObserver = createLinuxSessionLockObserver({
      platform: 'linux',
      env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${server.socketPath}` },
      uid: 1000,
      reconnectDelaysMs: [5]
    })
    cleanupFns.push(injectedObserver.subscribe(() => {}))
    await vi.waitFor(() => expect(server.calls.some((c) => c.member === 'GetUser')).toBe(true))
    expect(server.calls.some((c) => c.member === 'AddMatch')).toBe(false)
    expect(injectedObserver.isLocked()).toBe(false)

    // Non-Linux, disabled bus, and missing socket never open a socket connection.
    const countBefore = server.connectionCount()
    for (const opts of [
      {
        platform: 'darwin' as const,
        env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${server.socketPath}` }
      },
      { platform: 'linux' as const, env: { DBUS_SYSTEM_BUS_ADDRESS: 'disabled:' } },
      {
        platform: 'linux' as const,
        env: { DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/tmp/orca-nonexistent-dbus-test.sock' }
      }
    ]) {
      const obs = createLinuxSessionLockObserver(opts)
      const unsub = obs.subscribe(() => {})
      expect(obs.isLocked()).toBe(false)
      unsub()
    }
    expect(server.connectionCount()).toBe(countBefore)
  })

  it('enforces handshake timeout, call timeout, pre-auth guard, and unexpected reply rejection', async () => {
    const callBus = (client: ReturnType<typeof connectSystemBus>, member: string) =>
      client.call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        iface: 'org.freedesktop.DBus',
        member
      })

    const stallServer = await startMockDbusServer(() => {}, { stallHandshake: true })
    let closeError: Error | undefined
    const stalledClient = connectSystemBus({
      socketPath: stallServer.socketPath,
      uid: 1000,
      timeoutMs: 30,
      onSignal: () => {},
      onClose: (err) => {
        closeError = err
      }
    })
    cleanupFns.push(() => stalledClient.close())

    await expect(callBus(stalledClient, 'Hello')).rejects.toThrow(
      'D-Bus connection not authenticated'
    )
    await expect(stalledClient.ready).rejects.toThrow('D-Bus SASL handshake timed out')
    expect(closeError?.message).toBe('D-Bus SASL handshake timed out')

    const server = await startMockDbusServer((msg, reply) => {
      if (msg.member === 'BadReply') {
        reply.socket.write(
          buildDbusFrame({
            type: DBUS_TYPE_METHOD_CALL,
            serial: 500,
            replySerial: msg.serial,
            path: '/org/freedesktop/DBus',
            iface: 'org.freedesktop.DBus',
            member: 'Bogus'
          })
        )
      }
    })
    const client = connectSystemBus({
      socketPath: server.socketPath,
      uid: 1000,
      timeoutMs: 30,
      onSignal: () => {},
      onClose: () => {}
    })
    cleanupFns.push(() => client.close())
    await client.ready

    await expect(callBus(client, 'BadReply')).rejects.toThrow('Unexpected D-Bus reply type: 1')
    await expect(callBus(client, 'StallCall')).rejects.toThrow('D-Bus call StallCall timed out')
  })
})
