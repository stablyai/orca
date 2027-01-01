import nacl from 'tweetnacl'
import { beforeEach, expect, it, vi } from 'vitest'
import { setComputerRemoved } from '../../host-catalog/removed-computers'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import {
  answer,
  cloud,
  codeFor,
  keysOf,
  listed,
  listOf
} from '../../test-support/phone-account-cloud-fixture'
import type { PhoneAccount } from '../phone-account'
import { createPhoneComputers } from './phone-computers'

// The real list, asking and choosing; signing in, the pairing itself and the host store are stand-ins.

const phone = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  hosts: new Array<HostCatalogEntry>(),
  beforePairing: async (): Promise<void> => {}
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => phone.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void phone.storage.set(key, value)
  }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios', constants: {} } }))
vi.mock('expo-constants', () => ({ default: { deviceName: 'Alex’s phone' } }))
vi.mock('../phone-account', () => ({ phoneAccount: {} }))
vi.mock('../../host-descriptors/direct-pairing-installations', () => ({
  forgetHostInstallation: () => {}
}))
vi.mock('../../host-catalog/host-store', () => ({ loadHostCatalog: async () => [...phone.hosts] }))
vi.mock('../../pairing/pre-profile-pairing-coordinator', () => ({
  startPreProfilePairing: ({ offer }: { offer: { publicKeyB64: string } }) => {
    let isLeft = false
    const result = phone.beforePairing().then(() => {
      if (isLeft) {
        throw new Error('left')
      }
      phone.hosts.push(hostOf(offer.publicKeyB64))
      return { hostId: offer.publicKeyB64 }
    })
    return { result, dispose: () => void (isLeft = true) }
  }
}))

const SIGN_IN = 'sign-in-1'
const pair = nacl.box.keyPair()
const KEY = {
  publicKeyB64: Buffer.from(pair.publicKey).toString('base64'),
  secretKeyB64: Buffer.from(pair.secretKey).toString('base64')
}

function hostOf(publicKeyB64: string, more: { userDisconnected?: true } = {}): HostCatalogEntry {
  const host = {
    id: publicKeyB64,
    name: 'Mac',
    endpoint: '',
    publicKeyB64,
    lastConnected: 2,
    openedBy: SIGN_IN
  }
  return {
    ...host,
    credentialStatus: 'ready',
    profile: { ...host, ...more, deviceToken: 'device-token' }
  }
}

const MACS = [1, 2, 3, 4, 5, 6].map((seed) => listed(`Mac ${seed}`, seed))
const idsOf = (...at: number[]) => at.map((index) => MACS[index].computerId)
const asked = () => cloud.asks.map((ask) => ask.computerId)
const refused = { v: 1, state: 'refused', reason: 'not_this_account' }

/** The phone, signed in to an account with `MACS`; `refuses` are those that don't let it in. */
function signedInPhone(refuses: string[] = []) {
  cloud.answer = (ask) => {
    const mac = MACS.find((one) => one.computerId === ask.computerId)!
    return refuses.includes(mac.computerId) ? refused : codeFor(mac.publicKey)(ask)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the parts that the computers use.
  const account = {
    signInKey: () => SIGN_IN,
    subscribe: () => () => {},
    heldSession: () => null,
    computerKeys: async () => keysOf(...MACS.map((one) => one.publicKey)),
    freshToken: async () => ({
      status: 'ok',
      accessToken: 'access',
      phoneKey: KEY,
      phonePass: undefined
    })
  } as unknown as PhoneAccount
  const computers = createPhoneComputers(account, 'https://computers.example.com')
  computers.start(async () => {})
  const settled = async () => {
    await computers.refresh()
    await vi.waitFor(() => expect(computers.getState().connecting).toBe(false))
  }
  return { computers, settled }
}

beforeEach(() => {
  vi.stubGlobal('fetch', answer)
  phone.storage.clear()
  phone.hosts = []
  phone.beforePairing = async () => {}
  cloud.asks = []
  cloud.list = listOf(...MACS)
})

it('connects to as many computers as Home keeps connected, past one that refuses, each asked once', async () => {
  const { computers, settled } = signedInPhone(idsOf(1))
  const opened: string[] = []
  computers.connectByItself((hostId) => opened.push(hostId))
  await settled()
  expect(asked()).toEqual(['computer-1', 'computer-2', 'computer-3', 'computer-4'])
  expect(opened).toEqual([0, 2, 3].map((index) => MACS[index].publicKey))
  await settled()
  expect(asked()).toHaveLength(4)
})

it('asks none that is off, not allowed, or was taken off the phone', async () => {
  await setComputerRemoved(MACS[2].publicKey, true)
  cloud.list = listOf(
    { ...MACS[0], online: false },
    { ...MACS[1], unavailable: 'company_rule' },
    MACS[2],
    MACS[3]
  )
  const { computers, settled } = signedInPhone()
  computers.connectByItself(() => {})
  await settled()
  expect(asked()).toEqual(['computer-4'])
  await setComputerRemoved(MACS[2].publicKey, false)
  await computers.refresh()
  await vi.waitFor(() => expect(asked()).toEqual(['computer-4', 'computer-3']))
})

it('leaves alone the computers the phone has, and counts those that can be connected', async () => {
  phone.hosts = [
    hostOf(MACS[0].publicKey),
    hostOf(MACS[1].publicKey),
    hostOf(MACS[2].publicKey, { userDisconnected: true })
  ]
  const { computers, settled } = signedInPhone()
  computers.connectByItself(() => {})
  await settled()
  expect(asked()).toEqual(['computer-4'])
})

it('gives way to a tap, and asks nothing more once the app is left', async () => {
  const { computers, settled } = signedInPhone()
  const reached = Promise.withResolvers<void>()
  const go = Promise.withResolvers<void>()
  phone.beforePairing = async () => {
    phone.beforePairing = async () => {}
    reached.resolve()
    await go.promise
  }
  const stop = computers.connectByItself(() => {})
  await reached.promise
  const tapped = computers.open(MACS[4], new AbortController().signal)
  go.resolve()
  expect(await tapped).toEqual({ status: 'opened', hostId: MACS[4].publicKey })
  await settled()
  await computers.refresh()
  await vi.waitFor(() => expect(phone.hosts).toHaveLength(3))
  // The one the tap ended is not asked again by itself.
  expect(asked().filter((id) => id === 'computer-1')).toHaveLength(1)
  stop()
  phone.hosts = []
  const before = asked().length
  await computers.refresh()
  expect(asked()).toHaveLength(before)
})

it('goes on with the next computer when the app comes back before the one it left has ended', async () => {
  const { computers, settled } = signedInPhone()
  const reached = Promise.withResolvers<void>()
  const go = Promise.withResolvers<void>()
  phone.beforePairing = async () => {
    phone.beforePairing = async () => {}
    reached.resolve()
    await go.promise
  }
  const stop = computers.connectByItself(() => {})
  await reached.promise
  stop()
  computers.connectByItself(() => {})
  await settled()
  expect(asked()).toEqual(['computer-1', 'computer-2', 'computer-3', 'computer-4'])
  go.resolve()
})
