import { expect, it } from 'vitest'
import { encodeDbusMessage } from './dbus-wire'
import { dbusMessageLength, decodeDbusMessage } from './dbus-wire-reader'

// A GetSecrets reply captured from gnome-keyring 51.1 for an item holding "orca-test-secret".
const GNOME_KEYRING_GET_SECRETS_REPLY =
  '6c020101870000000e0000003d00000006017300040000003a312e3500000000080167000c617b6f286f6179617973297d00000000000000050175000400000007017300040000003a312e30000000007f000000000000002b0000002f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f3100230000002f6f72672f667265656465736b746f702f736563726574732f73657373696f6e2f73320000000000100000006f7263612d746573742d7365637265740a000000746578742f706c61696e00'

it('decodes a real Secret Service reply and round-trips the same body', () => {
  const frame = Buffer.from(GNOME_KEYRING_GET_SECRETS_REPLY, 'hex')
  expect(dbusMessageLength(frame)).toBe(frame.length)
  const reply = decodeDbusMessage(frame)
  expect(reply).toMatchObject({ type: 2, replySerial: 4, signature: 'a{o(oayays)}' })
  expect(reply.body).toEqual([
    [
      [
        '/org/freedesktop/secrets/collection/login/1',
        [
          '/org/freedesktop/secrets/session/s2',
          Buffer.alloc(0),
          Buffer.from('orca-test-secret'),
          'text/plain'
        ]
      ]
    ]
  ])

  const reencoded = encodeDbusMessage({
    type: 2,
    flags: reply.flags,
    serial: reply.serial,
    replySerial: reply.replySerial,
    destination: reply.destination,
    signature: reply.signature,
    body: reply.body
  })
  expect(decodeDbusMessage(reencoded).body).toEqual(reply.body)
})

it('round-trips the call arguments the key readers send', () => {
  const body = [
    ['plain', ['s', '']],
    [['xdg:schema', 'org.freedesktop.portal.Secret']],
    7,
    -1n,
    true
  ]
  const frame = encodeDbusMessage({
    type: 1,
    flags: 0,
    serial: 9,
    destination: 'org.kde.kwalletd6',
    path: '/modules/kwalletd6',
    interface: 'org.kde.KWallet',
    member: 'open',
    signature: '(sv)a{ss}uxb',
    body
  })
  expect(dbusMessageLength(frame)).toBe(frame.length)
  expect(decodeDbusMessage(frame)).toMatchObject({
    member: 'open',
    body: [['plain', ''], [['xdg:schema', 'org.freedesktop.portal.Secret']], 7, -1n, true]
  })
})
