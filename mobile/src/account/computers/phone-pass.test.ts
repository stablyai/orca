import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RelayE2eeLink } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { pairingRelay } from '../../test-support/rpc-recording/fixtures/relay-pairing-fixtures'
import { connectMobileRelayRpcSession } from '../../transport/relay/mobile-relay-rpc-session'
import { connect } from '../../transport/rpc/direct-rpc-connect'
import { publishConnectionRevival } from '../../diagnostics/connection/connection-revival-signal'
import type { HostProfile } from '../../host-catalog/host-profile'
import * as hostActions from '../../host-catalog/host-action'
import type { PhoneToken } from '../phone-account'
import { keepPassShown, showPassOf } from './phone-pass'

// The phone's real connections, direct and through the relay, to a small computer that serves nothing
// until it was shown a pass it takes. Only encryption, sockets and the sign-in are stand-ins.

type SignIn = {
  freshToken: (refused?: string) => Promise<PhoneToken>
  held: Extract<PhoneToken, { status: 'ok' }> | null
}
const account = vi.hoisted((): SignIn => ({
  freshToken: async () => ({ status: 'unavailable' }),
  held: null
}))
vi.mock('../phone-account', () => ({
  storedSignIn: async () =>
    account.held && {
      publicKeyB64: account.held.phoneKey.publicKeyB64,
      pass: account.held.phonePass?.token
    },
  phoneAccount: {
    freshToken: async (refused?: string) => {
      const token = await account.freshToken(refused)
      account.held = token.status === 'ok' ? token : account.held
      return token
    },
    heldSession: () => account.held
  }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock(
  '../../transport/encryption/direct-e2ee-framing-policy',
  () => import('../../transport/rpc/legacy-direct-framing-test-policy')
)
vi.mock('../../transport/encryption/e2ee', () => ({
  generateKeyPair: () => ({ publicKey: new Uint8Array(32), secretKey: new Uint8Array(32) }),
  deriveSharedKey: () => new Uint8Array(32),
  publicKeyFromBase64: () => new Uint8Array(32),
  publicKeyToBase64: () => 'key',
  encrypt: (plaintext: string) => `encrypted:${plaintext}`,
  decrypt: (raw: string) => raw.replace(/^encrypted:/, ''),
  decryptBytes: (bytes: Uint8Array) => bytes
}))
vi.mock('../../transport/encryption/mobile-relay-client-platform', () => ({
  createMobileRelayClientPlatform: () => ({}),
  MOBILE_RELAY_CLIENT_PLATFORM: {}
}))
vi.mock('../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link', () => ({
  RelayE2eeLink: class {
    constructor(options: ConstructorParameters<typeof RelayE2eeLink>[0]) {
      const send = (text: string) => (computer.hear(text, options.onText), true)
      this.sendText = send
      this.sendEarlyText = send
      queueMicrotask(() => {
        options.onReadyAccepted?.()
        options.onAuthenticated()
      })
    }
    sendText: (text: string) => boolean
    sendEarlyText: (text: string) => boolean
    isDeviceKeyAuthenticated = () => true
    getTranscriptHashB64 = () => null
    close = () => {}
  }
}))

const computer = {
  heard: new Array<string>(),
  /** The pass it holds; it forgets it when it restarts. */
  holds: '',
  takes: (_pass: string): string | null => null,
  hear(text: string, reply: (text: string) => void): void {
    const { id, method, params } = JSON.parse(text)
    this.heard.push(method === 'pairing.renewPhonePass' ? params.phonePass : method)
    const answer = (body: object) => queueMicrotask(() => reply(JSON.stringify({ id, ...body })))
    if (method === 'pairing.renewPhonePass') {
      const reason = this.takes(params.phonePass)
      this.holds = reason ? this.holds : params.phonePass
      const state = reason ? { state: 'refused', reason } : { state: 'ok' }
      return answer({ ok: true, result: { v: 1, ...state } })
    }
    if (!this.holds) {
      return answer({ ok: false, error: { code: 'phone_pass_required', message: 'No pass' } })
    }
    const { inviteToken: _token, inviteExpiresAt: _expiry, ...relay } = pairingRelay()
    const resumeConfirmation = {
      v: 1,
      reqId: params?.resumeConfirmReqId,
      currentVersion: 1,
      acceptedAs: 'current',
      renewed: false,
      resumeExpiresAt: Date.now() + 60 * 60_000
    }
    answer({ ok: true, result: { v: 1, relay, resumeConfirmation } })
  }
}

class Socket {
  static OPEN = 1
  static last: Socket | null = null
  readyState = 1
  onopen = () => {}
  onclose = (_event: object) => {}
  onmessage = (_event: { data: string }) => {}
  constructor() {
    Socket.last = this
    queueMicrotask(() => {
      this.onopen()
      this.onmessage({ data: JSON.stringify({ type: 'e2ee_ready' }) })
      this.onmessage({ data: 'encrypted:{"type":"e2ee_authenticated"}' })
    })
  }
  send(text: string): void {
    if (text.startsWith('encrypted:') && text.includes('"method"')) {
      computer.hear(text.slice(10), (data) => this.onmessage({ data: `encrypted:${data}` }))
    }
  }
  close(): void {
    this.readyState = 3
    this.onclose({})
  }
}

const HOST: HostProfile = {
  id: 'host-1',
  name: 'Studio Mac',
  endpoint: 'ws://192.168.1.2:1',
  deviceToken: 'device-token',
  publicKeyB64: 'computer-key',
  lastConnected: 1,
  openedBy: 'sign-in'
}

const dial = {
  direct: (host: HostProfile) =>
    connect(host.endpoint, host.deviceToken, host.publicKeyB64, { showPass: showPassOf(host) }),
  relay: (host: HostProfile) =>
    connectMobileRelayRpcSession({
      relay: pairingRelay(),
      resumeToken: 'resume',
      resumeCredentialVersion: 1,
      resumeConfirmReqId: 'confirm-1',
      deviceToken: host.deviceToken,
      desktopPublicKeyB64: host.publicKeyB64,
      showPass: showPassOf(host)
    })
}
const BOTH = ['direct', 'relay'] as const
const EARLY = {
  direct: ['runtime.clientCapabilities.update'],
  relay: ['runtime.clientCapabilities.update', 'pairing.getEndpoints']
}

const signedIn = (pass: string, key = 'sign-in'): Extract<PhoneToken, { status: 'ok' }> => ({
  status: 'ok',
  userId: 'usr_alex',
  accessToken: `access-of-${pass}`,
  phoneKey: { publicKeyB64: key, secretKeyB64: 'secret' },
  phonePass: { token: pass, expiresAt: 1 }
})
const settled = () => vi.advanceTimersByTimeAsync(10)

beforeEach(async () => {
  // Loaded before the clock is faked, which a module load does not wait for.
  await import('../phone-account')
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  Object.assign(computer, { heard: [], holds: '', takes: () => null })
  account.freshToken = async () => signedIn('pass-1')
  account.held = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each(BOTH)('shows the pass before any other call, %s', async (path) => {
  const client = dial[path](HOST)
  const status = client.sendRequest('status.get')
  await settled()
  expect(client.getState()).toBe('connected')
  expect(await status).toMatchObject({ ok: true })
  expect(computer.heard).toEqual(['pass-1', ...EARLY[path], 'status.get'])
  client.close()
})

it.each(BOTH)(
  'an observer uses the front app’s pass only for the matching sign-in, %s',
  async (path) => {
    const observer = vi.spyOn(hostActions, 'isHostCatalogObserver').mockReturnValue(true)
    account.held = signedIn('stored')
    const client = dial[path](HOST)
    const stop = keepPassShown(HOST, client)
    try {
      await settled()
      expect(computer.holds).toBe('stored')
      account.held = signedIn('other-pass', 'other-sign-in')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(computer.holds).toBe('stored')
      account.held = signedIn('new-stored')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(computer.holds).toBe('new-stored')
    } finally {
      stop()
      client.close()
      observer.mockRestore()
    }
  }
)

it.each(BOTH)('shows a computer paired by code nothing, and asks for nothing, %s', async (path) => {
  account.freshToken = vi.fn(account.freshToken)
  computer.holds = 'needs none'
  const { openedBy: _none, ...host } = HOST
  const client = dial[path](host)
  const stop = keepPassShown(host, client)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(client.getState()).toBe('connected')
  // The rest are the connection's own health checks.
  expect(computer.heard.filter((method) => method !== 'status.get')).toEqual(EARLY[path])
  expect(account.freshToken).not.toHaveBeenCalled()
  stop()
  client.close()
})

it.each(BOTH)(
  'connects without a newer pass while the computer still holds one, %s',
  async (path) => {
    account.freshToken = async () => ({ status: 'unavailable' })
    computer.holds = 'pass-0'
    const client = dial[path](HOST)
    await settled()
    expect(client.getState()).toBe('connected')
    client.close()
  }
)

it.each(BOTH)('is not connected while the computer serves it nothing, %s', async (path) => {
  account.freshToken = async () => ({ status: 'unavailable' })
  const states: string[] = []
  const client = dial[path](HOST)
  client.onStateChange((state) => states.push(state))
  await settled()
  expect(states).not.toContain('connected')
  expect(states).not.toContain('auth-failed')
  if (path === 'direct') {
    // The next dial, by itself, once there is a pass again.
    account.freshToken = async () => signedIn('pass-1')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(client.getState()).toBe('connected')
  }
  client.close()
})

it('gets a newer pass once when the computer refuses the first', async () => {
  account.freshToken = async (refused) =>
    signedIn(refused === 'access-of-pass-1' ? 'pass-2' : 'pass-1')
  computer.takes = (pass) => (pass === 'pass-1' ? 'pass_expired' : null)
  const client = dial.direct(HOST)
  await settled()
  expect(computer.heard).toEqual(['pass-1', 'pass-2', ...EARLY.direct])
  client.close()
})

it('never shows a computer the pass of another sign-in', async () => {
  account.freshToken = async () => signedIn('pass-1', 'another sign-in')
  const client = dial.direct(HOST)
  await settled()
  expect(computer.heard).not.toContain('pass-1')
  client.close()
})

it('shows each newer pass while connected, and keeps the connection when there is none', async () => {
  const client = dial.direct(HOST)
  const stop = keepPassShown(HOST, client)
  await vi.advanceTimersByTimeAsync(3 * 60_000)
  account.freshToken = async () => ({ status: 'unavailable' })
  await vi.advanceTimersByTimeAsync(3 * 60_000)
  expect(client.getState()).toBe('connected')
  account.freshToken = async () => signedIn('pass-2')
  await vi.advanceTimersByTimeAsync(3 * 60_000)
  expect(computer.holds).toBe('pass-2')
  expect(computer.heard.filter((method) => method === 'pass-2')).toHaveLength(1)
  stop()
  client.close()
})

it.each(BOTH)('does not wait long for a sign-in service that hangs, %s', async (path) => {
  account.freshToken = () => new Promise(() => {})
  account.held = signedIn('pass-0')
  const client = dial[path](HOST)
  await vi.advanceTimersByTimeAsync(3_100)
  expect(client.getState()).toBe('connected')
  expect(computer.heard).toEqual(['pass-0', ...EARLY[path]])
  client.close()
})

it('does not wait longer when the computer refuses the first pass', async () => {
  const [first, second] = [Promise.withResolvers<PhoneToken>(), Promise.withResolvers<PhoneToken>()]
  account.freshToken = (refused) => (refused ? second : first).promise
  computer.holds = 'pass-0'
  computer.takes = () => 'pass_expired'
  const client = dial.direct(HOST)
  await vi.advanceTimersByTimeAsync(2_000)
  first.resolve(signedIn('pass-1'))
  await vi.advanceTimersByTimeAsync(1_100)
  expect(client.getState()).toBe('connected')
  client.close()
})

it('shows a newer pass as soon as the app is back, one round at a time', async () => {
  const client = dial.direct(HOST)
  const stop = keepPassShown(HOST, client)
  await vi.advanceTimersByTimeAsync(61_000)
  const renewal = Promise.withResolvers<PhoneToken>()
  account.freshToken = vi.fn(() => renewal.promise)
  publishConnectionRevival('app-resume')
  publishConnectionRevival('app-resume')
  renewal.resolve(signedIn('pass-2'))
  await settled()
  expect(account.freshToken).toHaveBeenCalledTimes(1)
  expect(computer.holds).toBe('pass-2')
  stop()
  client.close()
})

it('does not send a refused pass again', async () => {
  const client = dial.direct(HOST)
  const stop = keepPassShown(HOST, client)
  await settled()
  computer.heard = []
  computer.takes = () => 'bad_pass'
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(computer.heard.filter((method) => method === 'pass-1')).toHaveLength(1)
  stop()
  client.close()
})

it('sends nothing on a connection that came after the one it waited for', async () => {
  const slow = Promise.withResolvers<PhoneToken>()
  account.freshToken = () => slow.promise
  const client = dial.direct(HOST)
  await settled()
  account.freshToken = async () => signedIn('pass-2')
  Socket.last?.close()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(computer.heard).toEqual(['pass-2', ...EARLY.direct])
  slow.resolve(signedIn('pass-1'))
  await settled()
  expect(computer.heard).toEqual(['pass-2', ...EARLY.direct])
  client.close()
})
