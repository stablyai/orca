import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildDbusFrame,
  startMockDbusServer,
  type MockDbusReply,
  type MockDbusServer
} from './dbus-mock-server.test-fixture'
import {
  DBUS_MAX_MESSAGE_BYTES,
  DBUS_TYPE_METHOD_RETURN,
  DBUS_TYPE_SIGNAL,
  type DbusMessage
} from './dbus-wire-decoder'
import { createLinuxSessionLockObserver } from './linux-session-lock'

const TEST_LOGIN1_OWNER = ':1.42'
const TEST_SESSION_PATH = '/org/freedesktop/login1/session/_34'

function buildNameOwnerChangedSignal(options: {
  serial: number
  name: string
  oldOwner: string
  newOwner: string
}): Buffer {
  return buildDbusFrame({
    type: DBUS_TYPE_SIGNAL,
    serial: options.serial,
    sender: 'org.freedesktop.DBus',
    path: '/org/freedesktop/DBus',
    iface: 'org.freedesktop.DBus',
    member: 'NameOwnerChanged',
    signature: 'sss',
    writeBody: (w) => {
      w.str(options.name)
      w.str(options.oldOwner)
      w.str(options.newOwner)
    }
  })
}

function buildPropertiesChangedSignal(options: {
  serial: number
  path: string
  sender?: string
  ifaceName?: string
  lockedHint?: boolean
  invalidated?: string[]
}): Buffer {
  return buildDbusFrame({
    type: DBUS_TYPE_SIGNAL,
    serial: options.serial,
    sender: options.sender ?? TEST_LOGIN1_OWNER,
    path: options.path,
    iface: 'org.freedesktop.DBus.Properties',
    member: 'PropertiesChanged',
    signature: 'sa{sv}as',
    writeBody: (w) => {
      w.str(options.ifaceName ?? 'org.freedesktop.login1.Session')
      w.array(8, (aw) => {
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

const cleanupFns: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (cleanupFns.length > 0) {
    await cleanupFns.pop()?.()
  }
})

async function startManagedServer(
  onCall: (msg: DbusMessage, reply: MockDbusReply) => void
): Promise<MockDbusServer> {
  const server = await startMockDbusServer(onCall)
  cleanupFns.push(server.close)
  return server
}

function startLogin1Server(
  options: {
    getLockedHint?: () => boolean
    getLogin1Owner?: () => string
    onGetLockedHint?: (reply: MockDbusReply, msg: DbusMessage) => void
    onGetSession?: (reply: MockDbusReply) => void
    onGetUser?: (reply: MockDbusReply) => void
  } = {}
): Promise<MockDbusServer> {
  return startManagedServer((msg, reply) => {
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
    } else if (msg.member === 'GetNameOwner') {
      reply.ok('s', (w) => w.str(options.getLogin1Owner?.() ?? TEST_LOGIN1_OWNER))
    } else if (msg.member === 'AddMatch') {
      reply.ok('', () => {})
    } else if (msg.member === 'Get' && msg.body[1] === 'LockedHint') {
      if (options.onGetLockedHint) {
        options.onGetLockedHint(reply, msg)
      } else {
        reply.ok('v', (w) => {
          w.sig('b')
          w.u32(options.getLockedHint?.() ? 1 : 0)
        })
      }
    }
  })
}

describe('createLinuxSessionLockObserver over real IPC socket', () => {
  it('installs AddMatch before initial Properties.Get, validates sender, and tracks LockedHint', async () => {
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
      expect(server.calls.map((c) => c.member)).toEqual([
        'Hello',
        'GetSession',
        'AddMatch',
        'GetNameOwner',
        'AddMatch',
        'Get'
      ])
    })
    expect(server.connectionCount()).toBe(1)
    expect(observer.isLocked()).toBe(false)

    // Unrelated interface, unrelated path, and spoofed sender signals must all be ignored.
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
    server.emitSignal(
      buildPropertiesChangedSignal({
        serial: 202,
        path: TEST_SESSION_PATH,
        sender: ':1.999',
        lockedHint: true
      })
    )
    // Flush the ordered stream with an invalidated signal (lockedHint is still false) and prove
    // none of the ignored signals flipped lock state.
    server.emitSignal(
      buildPropertiesChangedSignal({
        serial: 203,
        path: TEST_SESSION_PATH,
        invalidated: ['LockedHint']
      })
    )
    await vi.waitFor(() => expect(server.calls.filter((c) => c.member === 'Get').length).toBe(2))
    expect(observer.isLocked()).toBe(false)
    expect(events).toEqual([])

    // Real lock -> duplicate lock (deduped) -> unlock.
    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 204, path: TEST_SESSION_PATH, lockedHint: true })
    )
    await vi.waitFor(() => expect(observer.isLocked()).toBe(true))
    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 205, path: TEST_SESSION_PATH, lockedHint: true })
    )
    server.emitSignal(
      buildPropertiesChangedSignal({ serial: 206, path: TEST_SESSION_PATH, lockedHint: false })
    )
    await vi.waitFor(() => expect(observer.isLocked()).toBe(false))
    expect(events).toEqual([true, false])

    // NameOwnerChanged updates the trusted login1 sender and ignores the old owner.
    server.emitSignal(
      buildNameOwnerChangedSignal({
        serial: 207,
        name: 'org.freedesktop.login1',
        oldOwner: TEST_LOGIN1_OWNER,
        newOwner: ':1.77'
      })
    )
    await vi.waitFor(() => expect(server.calls.filter((c) => c.member === 'Get').length).toBe(3))
    server.emitSignal(
      buildPropertiesChangedSignal({
        serial: 208,
        path: TEST_SESSION_PATH,
        sender: TEST_LOGIN1_OWNER,
        lockedHint: true
      })
    )
    server.emitSignal(
      buildPropertiesChangedSignal({
        serial: 209,
        path: TEST_SESSION_PATH,
        sender: ':1.77',
        invalidated: ['LockedHint']
      })
    )
    await vi.waitFor(() => expect(server.calls.filter((c) => c.member === 'Get').length).toBe(4))
    expect(observer.isLocked()).toBe(false)

    // Invalidated property from the new owner triggers re-query of LockedHint.
    lockedHint = true
    server.emitSignal(
      buildPropertiesChangedSignal({
        serial: 210,
        path: TEST_SESSION_PATH,
        sender: ':1.77',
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
      expect(server.calls.map((c) => c.member)).toEqual([
        'Hello',
        'GetSession',
        'AddMatch',
        'GetNameOwner',
        'AddMatch',
        'Get'
      ])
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
    const server = await startManagedServer((msg, reply) => {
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
      } else if (msg.member === 'GetNameOwner') {
        reply.ok('s', (w) => w.str(TEST_LOGIN1_OWNER))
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
      `AddMatch:type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='org.freedesktop.login1'`,
      'GetNameOwner:org.freedesktop.login1',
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
    const missingSocketPath =
      process.platform === 'win32'
        ? '\\\\.\\pipe\\orca-nonexistent-dbus-test'
        : '/tmp/orca-nonexistent-dbus-test.sock'
    const countBefore = server.connectionCount()
    for (const opts of [
      {
        platform: 'darwin' as const,
        env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${server.socketPath}` }
      },
      { platform: 'linux' as const, env: { DBUS_SYSTEM_BUS_ADDRESS: 'disabled:' } },
      {
        platform: 'linux' as const,
        env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${missingSocketPath}` }
      }
    ]) {
      const obs = createLinuxSessionLockObserver(opts)
      const unsub = obs.subscribe(() => {})
      expect(obs.isLocked()).toBe(false)
      unsub()
    }
    expect(server.connectionCount()).toBe(countBefore)
  })

  it('falls back to the next configured socket, skips oversized frames, and recovers past initial outages', async () => {
    let startupFailures = 3
    let lockedHint = false
    const server = await startLogin1Server({
      getLockedHint: () => lockedHint,
      onGetSession: (reply) => {
        if (startupFailures > 0) {
          startupFailures -= 1
          reply.error('org.freedesktop.DBus.Error.ServiceUnknown', 'booting')
          return
        }
        reply.ok('o', (w) => w.str(TEST_SESSION_PATH))
      },
      onGetUser: (reply) => reply.error('org.freedesktop.DBus.Error.ServiceUnknown', 'booting')
    })

    const missingSocketPath =
      process.platform === 'win32'
        ? '\\\\.\\pipe\\orca-missing-fallback-test'
        : '/tmp/orca-missing-fallback-test.sock'
    const observer = createLinuxSessionLockObserver({
      platform: 'linux',
      env: {
        DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${missingSocketPath};unix:path=${server.socketPath}`
      },
      uid: 1000,
      reconnectDelaysMs: [10, 15]
    })
    const unsub = observer.subscribe(() => {})
    cleanupFns.push(unsub)

    // 3 initial failures exceed reconnectDelaysMs.length (2), yet the 4th attempt recovers.
    await vi.waitFor(() => expect(server.calls.filter((c) => c.member === 'Get').length).toBe(1))
    expect(server.connectionCount()).toBe(4)

    // Emit an oversized (>1 MiB) valid D-Bus frame in two chunks followed by a normal lock signal.
    const oversizedBodyLen = DBUS_MAX_MESSAGE_BYTES + 64
    const oversizedHeader = Buffer.alloc(16)
    oversizedHeader[0] = 0x6c
    oversizedHeader[1] = DBUS_TYPE_SIGNAL
    oversizedHeader[3] = 1
    oversizedHeader.writeUInt32LE(oversizedBodyLen, 4)
    oversizedHeader.writeUInt32LE(900, 8)
    oversizedHeader.writeUInt32LE(0, 12)
    const half = Math.floor(oversizedBodyLen / 2)
    server.emitSignal(Buffer.concat([oversizedHeader, Buffer.alloc(half)]))
    server.emitSignal(
      Buffer.concat([
        Buffer.alloc(oversizedBodyLen - half),
        buildPropertiesChangedSignal({ serial: 901, path: TEST_SESSION_PATH, lockedHint: true })
      ])
    )
    await vi.waitFor(() => expect(observer.isLocked()).toBe(true))
    expect(server.connectionCount()).toBe(4)

    // Unsubscribing cancels any further connections.
    unsub()
    expect(observer.isLocked()).toBe(false)
  })

  it('ignores a LockedHint reply when the same chunk triggers a disconnect', async () => {
    const server = await startLogin1Server({
      onGetLockedHint: (reply, msg) => {
        const okFrame = buildDbusFrame({
          type: DBUS_TYPE_METHOD_RETURN,
          serial: 700,
          replySerial: msg.serial,
          signature: 'v',
          writeBody: (w) => {
            w.sig('b')
            w.u32(1)
          }
        })
        // Trailing malformed 16-byte header forces teardown in the same socket data callback.
        const badFrame = Buffer.alloc(16)
        badFrame[0] = 0x58
        reply.socket.write(Buffer.concat([okFrame, badFrame]))
      }
    })

    const observer = createLinuxSessionLockObserver({
      platform: 'linux',
      env: { DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${server.socketPath}` },
      uid: 1000,
      reconnectDelaysMs: []
    })
    const events: boolean[] = []
    cleanupFns.push(observer.subscribe((locked) => events.push(locked)))

    await vi.waitFor(() => {
      expect(server.calls.filter((c) => c.member === 'Get').length).toBe(1)
      expect(server.activeConnections()).toBe(0)
    })
    await Promise.resolve()
    expect(observer.isLocked()).toBe(false)
    expect(events).toEqual([])
  })
})
