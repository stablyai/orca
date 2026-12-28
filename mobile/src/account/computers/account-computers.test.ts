import { expect, it } from 'vitest'
import { ComputersSchema } from '../../../../src/shared/connector-computer-contract'
import {
  canRemove,
  readAccountList,
  withAccountComputers,
  type AccountList
} from './account-computers'

const DAY = 24 * 60 * 60_000
const NOW = 100 * DAY

const key = (seed: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(seed)))
const [SCANNED, OPENED, OTHER, FOURTH] = [key(1), key(2), key(3), key(4)]

const host = (publicKeyB64: string, openedBy?: string) => ({
  id: `host-${publicKeyB64}`,
  name: publicKeyB64,
  endpoint: 'ws://192.168.1.2:6768',
  publicKeyB64,
  lastConnected: NOW,
  credentialStatus: 'ready' as const,
  profile: null,
  ...(openedBy ? { openedBy } : {})
})
const scanned = host(SCANNED)
const opened = host(OPENED, 'me')
const row = (publicKey: string, more: object = {}) => ({
  computerId: `c-${publicKey.charCodeAt(1)}`,
  name: 'Studio Mac',
  platform: 'darwin',
  publicKey,
  online: false,
  lastActiveAt: NOW,
  ...more
})
const read = (rows: object[], before: AccountList | null = null, phoneNow = NOW) =>
  readAccountList(
    ComputersSchema.parse({ v: 1, serverNow: NOW, computers: rows }),
    before,
    phoneNow
  )
const shown = (
  list: AccountList | null,
  stored = [scanned, opened],
  signIn: string | null = 'me'
) => withAccountComputers(stored, { list }, signIn).map((one) => one.publicKeyB64)

it('lists each computer once, also one that is paired by code too', () => {
  expect(shown(read([row(SCANNED), row(OPENED), row(OTHER), row(OTHER)]))).toEqual([
    SCANNED,
    OPENED,
    OTHER
  ])
})

it('hides what was not used for 30 days, but never one paired by code or one without a time', () => {
  const old = { lastActiveAt: NOW - 31 * DAY }
  const list = read([
    row(SCANNED, old),
    row(OPENED, old),
    row(OTHER, { lastActiveAt: 'soon' }),
    row(FOURTH, { ...old, online: true })
  ])
  expect(shown(list).toSorted()).toEqual([SCANNED, OTHER, FOURTH].toSorted())
  expect(canRemove(scanned, { list, signedIn: true })).toBe(false)
})

it('tells the 30 days by the clock of the service, however wrong the phone’s is', () => {
  const list = read([row(OPENED, { lastActiveAt: NOW - DAY })], null, NOW + 400 * DAY)
  expect(shown(list)).toEqual([SCANNED, OPENED])
  expect(list.computers[0]?.lastActiveAt).toBe(NOW + 399 * DAY)
})

it('hides an opened computer only once a list was read that no longer has it', () => {
  expect(shown(null)).toEqual([SCANNED, OPENED])
  expect(shown(read([]))).toEqual([SCANNED])
})

it('keeps an opened computer, and Remove away, when its row can’t be read', () => {
  const list = read([row(OPENED, { name: 7 }), row(SCANNED, { platform: '' }), row(OTHER)])
  expect(shown(list)).toEqual([SCANNED, OPENED, OTHER])
  expect(canRemove(scanned, { list, signedIn: true })).toBe(false)
  // Not even the key: any computer that seems gone may be that one.
  expect(shown(read([row(OPENED, { publicKey: 7 }), row(OTHER)]))).toEqual([SCANNED, OPENED, OTHER])
  const later = read([row(SCANNED, { publicKey: 7 }), row(OTHER)], read([row(SCANNED)]))
  expect(canRemove(scanned, { list: later, signedIn: true })).toBe(false)
  const unused = read([row(OPENED, { lastActiveAt: NOW - 31 * DAY })])
  expect(shown(read([row(OPENED, { name: 7 }), row(OTHER)], unused))).toContain(OPENED)
  expect(shown(read([row(OPENED, { name: 7 })], unused))).toContain(OPENED)
  // No row at all: the list before counts, and what the keys tell is added.
  const none = read([row(SCANNED, { name: 7 })], read([row(OPENED), row(OTHER)]))
  expect(shown(none)).toEqual([SCANNED, OPENED, OTHER])
  expect(canRemove(scanned, { list: none, signedIn: true })).toBe(false)
})

it('never brings back a computer that left the account because another row can’t be read', () => {
  const broken = { name: 7 }
  const lost = { publicKey: 7 }
  const left = read([row(OTHER)], read([row(OPENED), row(OTHER)]))
  expect(shown(read([row(OTHER, broken)], left))).toEqual([SCANNED, OTHER])
  expect(shown(read([row(OTHER), row(FOURTH, lost)], left))).toEqual([SCANNED, OTHER])
  expect(shown(read([row(OTHER, broken)], read([])))).toEqual([SCANNED])
  // Still so after a second one, and a computer that was there until then stays.
  expect(shown(read([row(FOURTH, lost)], read([row(FOURTH, lost)], left)))).toEqual([
    SCANNED,
    OTHER
  ])
  const there = read([row(OPENED), row(OTHER)])
  expect(shown(read([row(OTHER), row(FOURTH, lost)], there))).toEqual([SCANNED, OPENED, OTHER])
})

it('keeps a computer that was never opened while its row can’t be read, until it is gone', () => {
  const before = read([row(OTHER), row(FOURTH)])
  const unread = read([row(OTHER, { name: 7 }), row(FOURTH)], before)
  expect(shown(unread, []).toSorted()).toEqual([OTHER, FOURTH].toSorted())
  expect(shown(read([row(OTHER, { publicKey: 7 }), row(FOURTH)], before), [])).toContain(OTHER)
  expect(shown(read([row(FOURTH)], unread), [])).toEqual([FOURTH])
})

it('shows the same one of two rows with one key, whichever comes first', () => {
  const rows = [
    row(OTHER, { computerId: 'a', name: 'Old name' }),
    row(OTHER, { computerId: 'b', name: 'New name' })
  ]
  expect(read(rows).computers).toEqual(read(rows.toReversed()).computers)
})

it('keeps the code pairing at sign-out, with Remove back, and nothing else', () => {
  expect(shown(null, [scanned, opened], null)).toEqual([SCANNED])
  expect(canRemove(scanned, { list: null, signedIn: false })).toBe(true)
  expect(canRemove(opened, { list: null, signedIn: false })).toBe(false)
})

it('offers Remove only once it is known that the computer is not on the account', () => {
  const offered = (list: AccountList | null) => canRemove(scanned, { list, signedIn: true })
  expect(offered(null)).toBe(false)
  expect(offered(read([row(OTHER), row(FOURTH, { publicKey: 7 })]))).toBe(false)
  expect(offered(read([row(OTHER)]))).toBe(true)
  expect(offered(read([row(OTHER), row(SCANNED)]))).toBe(false)
})
