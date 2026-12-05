import { afterEach, describe, expect, it } from 'vitest'
import { encodeDbusMethodCall } from './dbus-method-call-encoder'
import { buildDbusFrame, startMockDbusServer } from './dbus-mock-server.test-fixture'
import { connectSystemBus, resolveSystemBusSocketPaths } from './dbus-system-bus-client'
import {
  DBUS_TYPE_METHOD_CALL,
  DBUS_TYPE_METHOD_RETURN,
  DBUS_TYPE_SIGNAL,
  decodeDbusMessage
} from './dbus-wire-decoder'

const cleanupFns: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (cleanupFns.length > 0) {
    await cleanupFns.pop()?.()
  }
})

describe('resolveSystemBusSocketPaths', () => {
  it('defaults to /run/dbus/system_bus_socket when unset or blank', () => {
    expect(resolveSystemBusSocketPaths({})).toEqual(['/run/dbus/system_bus_socket'])
    expect(resolveSystemBusSocketPaths({ DBUS_SYSTEM_BUS_ADDRESS: '   ' })).toEqual([
      '/run/dbus/system_bus_socket'
    ])
  })

  it('parses unix:path and unix:abstract candidates in order and returns empty for disabled:', () => {
    expect(resolveSystemBusSocketPaths({ DBUS_SYSTEM_BUS_ADDRESS: 'disabled:' })).toEqual([])
    expect(
      resolveSystemBusSocketPaths({
        DBUS_SYSTEM_BUS_ADDRESS:
          'tcp:host=127.0.0.1;unix:abstract=/tmp/dbus%20abs,guid=1;unix:path=/tmp/my%20bus.sock,guid=abc'
      })
    ).toEqual(['\0/tmp/dbus abs', '/tmp/my bus.sock'])
  })
})

describe('D-Bus wire codec and transport', () => {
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
      const sigBuf = buildDbusFrame({
        littleEndian,
        type: DBUS_TYPE_SIGNAL,
        serial: 42,
        sender: ':1.42',
        path: '/org/freedesktop/login1/session/_34',
        iface: 'org.freedesktop.DBus.Properties',
        member: 'PropertiesChanged',
        signature: 'sa{sv}as',
        writeBody: (w) => {
          w.str('org.freedesktop.login1.Session')
          w.array(8, (aw) => {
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
            aw.struct(() => {
              aw.str('LockedHint')
              aw.sig('b')
              aw.u32(1)
            })
          })
          w.array(4, (aw) => aw.str('IdleHint'))
        }
      })
      expect(decodeDbusMessage(sigBuf.subarray(0, -1))).toBeNull()
      const decoded = decodeDbusMessage(sigBuf)
      expect(decoded?.bytesRead).toBe(sigBuf.length)
      expect(decoded?.message.type).toBe(DBUS_TYPE_SIGNAL)
      expect(decoded?.message.sender).toBe(':1.42')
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

  it('enforces handshake timeout, call timeout, pre-auth guard, and unexpected reply rejection', async () => {
    const callBus = (client: ReturnType<typeof connectSystemBus>, member: string) =>
      client.call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        iface: 'org.freedesktop.DBus',
        member
      })

    const stallServer = await startMockDbusServer(() => {}, { stallHandshake: true })
    cleanupFns.push(stallServer.close)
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
    cleanupFns.push(server.close)
    const client = connectSystemBus({
      socketPath: server.socketPath,
      uid: 1000,
      timeoutMs: 250,
      onSignal: () => {},
      onClose: () => {}
    })
    cleanupFns.push(() => client.close())
    await client.ready

    await expect(callBus(client, 'BadReply')).rejects.toThrow('Unexpected D-Bus reply type: 1')
    await expect(callBus(client, 'StallCall')).rejects.toThrow('D-Bus call StallCall timed out')
  })
})
