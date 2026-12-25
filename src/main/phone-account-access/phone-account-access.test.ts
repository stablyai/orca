// A signed-in computer and Orca Cloud, through the real connector link, pairing code maker and device
// list; the cloud is a fake that holds this computer to the contract's own schemas.
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import {
  ComputerOpenAnswerSchema,
  ComputerRegisterRequestSchema,
  ComputerRegisterSchema
} from '../../../cloud/packages/connector-contract/src/computer-messages'
import { openComputerCode } from '../../shared/bots/bot-team-share-seal'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_PHONE_SIGN_IN_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { decodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { FakeConnectorCloud } from '../connector-cloud/fake-connector-cloud.test-fixture'
import { fakeMachine, fakeSeam } from '../connector-cloud/fake-connector-seam.test-fixture'
import { FakeWakeSockets } from '../connector-cloud/fake-wake-socket.test-fixture'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { publishSystemResume, publishSystemSuspend } from '../power/system-power-lifecycle'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { AccountPhonesStore } from './account-phones-store'
import { SignedInPhones } from './signed-in-phones'
import { PhoneAccountAccess } from './phone-account-access'
import { PhonePassVerifier } from './phone-pass-verifier'
import { TeammatePhones } from './teammate-phones'
import {
  AUTH,
  auth,
  authFetch,
  b64,
  firstKey,
  pass,
  phone,
  resetAuth,
  secondKey,
  thief
} from './phone-pass.test-fixture'

const NOW = 1_800_000_000_000
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const WAKE_URL = 'wss://wake.test/v1/connector/wake'
const THIS_COMPUTER = '/v1/computers/this'
const SHARES = '/v1/test-shares'
const RELAY_HOST_ID = 'relayHostId00001'
const identity = {
  userId: 'ada',
  cloudProfileId: 'cp-ada',
  email: 'ada@example.test',
  linkedAt: 1
}
const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }
let root = ''
let server: OrcaRuntimeRpcServer
let access: PhoneAccountAccess
let phones: SignedInPhones
let connector: ConnectorCloud
let machine: ReturnType<typeof fakeMachine>
let wake: FakeWakeSockets
let connectorCloud: FakeConnectorCloud
let account: string | null
let onMint: () => void
let freshWakeToken: () => Promise<{ token: string; expiresAt: number }>
let cloud: {
  online: boolean
  serves: boolean
  requests: { method: string; path: string; token: string | null; machineId: string | null }[]
  asks: Record<string, unknown>[]
  removed: string[]
  answers: { id: string; answer: ReturnType<typeof ComputerOpenAnswerSchema.parse> }[]
  registered: ReturnType<typeof ComputerRegisterRequestSchema.parse>[]
  keepsAsks: boolean
  answerStatus: number
  // The answer lands, but its reply never comes back.
  losesReply: boolean
}

const fetchImpl: typeof globalThis.fetch = async (input, init) => {
  const { pathname } = new URL(String(input))
  if (pathname === SHARES) {
    return Response.json({}, { headers: { 'x-orca-wake-url': WAKE_URL } })
  }
  if (!pathname.startsWith('/v1/computers')) {
    return connectorCloud.fetch(input, init)
  }
  const headers = new Headers(init?.headers)
  cloud.requests.push({
    method: init?.method ?? 'GET',
    path: pathname,
    token: headers.get('authorization'),
    machineId: headers.get('x-orca-machine-id')
  })
  if (!cloud.online) {
    throw new TypeError('fetch failed')
  }
  if (!cloud.serves) {
    return Response.json({ error: 'not_found' }, { status: 404 })
  }
  const body: unknown = JSON.parse(String(init?.body))
  if (pathname === THIS_COMPUTER) {
    cloud.registered.push(ComputerRegisterRequestSchema.parse(body))
    const answer = {
      v: 1,
      serverNow: Date.now(),
      openRequests: cloud.asks,
      removedSessionIds: cloud.removed,
      wake: { wakeUrl: WAKE_URL, safetyPollMs: 180_000 }
    }
    ComputerRegisterSchema.parse(answer)
    return Response.json(answer)
  }
  const id = pathname.split('/').at(-1) ?? ''
  cloud.answers.push({ id, answer: ComputerOpenAnswerSchema.parse(body) })
  if (cloud.answerStatus !== 204) {
    return Response.json({ error: 'rate_limited' }, { status: cloud.answerStatus })
  }
  if (!cloud.keepsAsks) {
    cloud.asks = cloud.asks.filter((ask) => ask.requestId !== id)
  }
  if (cloud.losesReply) {
    throw new TypeError('fetch failed')
  }
  return new Response(null, { status: 204 })
}

function signIn(flags: Record<string, boolean> = { [ORCA_CLOUD_PHONE_SIGN_IN_FLAG]: true }): void {
  observeActiveTeamSession(root, profile.id, {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: NOW + HOUR_MS,
    identity,
    capabilities: {
      flags: { team_settings: true, ...flags },
      refreshedAt: NOW,
      teamPolicy: { orgIds: ['org-1'] }
    }
  })
}

const ask = (over: Record<string, unknown> = {}) => ({
  requestId: 'open-1',
  accountId: 'ada',
  sessionId: 'rtf_phone',
  sealKey: b64(phone.publicKey),
  phonePass: pass(),
  deviceName: "Ada's\u202e iPhone",
  expiresAt: Date.now() + 2 * MINUTE_MS,
  ...over
})

const settle = async (ms = 0): Promise<void> => {
  for (let step = 0; step < 50; step++) {
    await vi.advanceTimersByTimeAsync(ms / 50)
  }
}
const registers = () => cloud.requests.filter(({ path }) => path === THIS_COMPUTER).length
const rows = () => server.getDeviceRegistry()?.listDevices() ?? []
/** The cloud says a phone asked, on the one open socket. */
const wakeUp = async () => {
  wake.last?.emit('message', Buffer.from('{"type":"shares_changed"}'))
  await settle()
}
const opened = (index = 0, key = phone.secretKey, requestId = 'open-1') => {
  const answer = cloud.answers[index]?.answer
  const url =
    answer?.state === 'opened'
      ? openComputerCode(NODE_PAIRED_E2EE_PRIMITIVES, {
          sealSecretKey: key,
          sealed: answer.sealedCode,
          requestId
        })
      : null
  return url === null ? null : decodePairingOffer(url)
}

function build(kind: 'desktop' | 'serve' = 'desktop'): PhoneAccountAccess {
  const passes = new PhonePassVerifier({ origin: AUTH, fetchImpl: authFetch })
  return new PhoneAccountAccess({
    cloud: connector,
    kind,
    computer: () => ({
      name: 'Studio Mac',
      platform: 'darwin',
      publicKey: server.getE2EEPublicKey() ?? ''
    }),
    onComputerReady: () => () => {},
    passes,
    teammates: new TeammatePhones({
      passes,
      endPhones: (ended) => server.endTeammatePhones(ended)
    }),
    mintCode: (name, proved) => server.createAccountPhoneOffer(name, proved),
    endPhones: () => server.endAccountPhones(),
    linkedAccount: () => 'ada',
    phones,
    discardCode: (deviceId) => server.discardPendingMobilePairingDevice(deviceId),
    random: () => 0.5
  })
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-phone-access-'))
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath: root,
    enableWebSocket: true,
    wsPort: 0,
    pinnedBindHost: '127.0.0.1'
  })
  await server.start()
  onMint = () => {}
  server.setMobileRelayPairingProvider({
    createPairingRelay: async (relayDeviceId) => {
      onMint()
      const inviteExpiresAt = Date.now() + 5 * MINUTE_MS
      return {
        relay: {
          v: 1,
          directorUrl: 'https://director.example.com',
          cellUrl: 'https://cell.example.com',
          assignmentEpoch: 1,
          relayHostId: RELAY_HOST_ID,
          inviteToken: 'A'.repeat(43),
          e2eeFraming: 2,
          inviteExpiresAt
        },
        binding: {
          relayHostId: RELAY_HOST_ID,
          relayDeviceId,
          ownerIdentityKey: 'owner',
          inviteExpiresAt
        }
      }
    },
    onDeviceRevokeQueued: () => {},
    getEndpoints: async () => {
      throw new Error('unused')
    },
    provisionRelay: async () => {
      throw new Error('unused')
    }
  })
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
    now: NOW
  })
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (cipher) => cipher.toString(),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  })
  cloud = {
    online: true,
    serves: true,
    requests: [],
    asks: [],
    removed: [],
    answers: [],
    registered: [],
    keepsAsks: false,
    answerStatus: 204,
    losesReply: false
  }
  resetAuth()
  account = 'ada'
  freshWakeToken = async () => ({ token: 'wake-token', expiresAt: Date.now() + HOUR_MS })
  connectorCloud = new FakeConnectorCloud()
  wake = new FakeWakeSockets()
  const seam = fakeSeam()
  machine = fakeMachine(() => seam)
  machine.wanted = false
  connector = new ConnectorCloud({
    userDataPath: root,
    origin: connectorCloud.origin,
    machine,
    account: () => account,
    isFenced: () => false,
    mintFor: (who) => connectorCloud.mintFor(who),
    fetchImpl,
    signIn: {
      call: async (operation) => ({ status: 'ok', value: await operation('sign-in-token') }),
      machineId: async () => 'machine-id-000001',
      freshWakeToken: () => freshWakeToken()
    },
    wakeSocketFactory: wake.factory
  })
  connector.connect()
  initializeActiveTeamProfile(root, profile)
  phones = new SignedInPhones({
    store: new AccountPhonesStore(root),
    signedInAccount: () => account,
    signOutPhone: async () => true,
    reportOpened: async () => true,
    endPhones: (removed) => server.endAccountPhones(removed),
    forgetPhones: (kept) => server.forgetAccountPhones(kept)
  })
  await phones.load()
  access = build()
})

afterEach(async () => {
  access.stop()
  connector.fence()
  publishSystemResume()
  vi.useRealTimers()
  await server.stop()
  rmSync(root, { recursive: true, force: true })
})

describe('when a computer calls Orca Cloud', () => {
  it('makes no request signed out, switched off or on a server, and stops at once when turned off', async () => {
    access.start()
    await settle(2 * HOUR_MS)
    signIn({ [ORCA_CLOUD_PHONE_SIGN_IN_FLAG]: false })
    await settle(2 * HOUR_MS)
    // The name that builds without the pass check know.
    signIn({ 'mobile.signIn': true })
    await settle(2 * HOUR_MS)
    account = null
    signIn({ 'mobile.signInWithPass': true })
    await settle(2 * HOUR_MS)
    const headless = build('serve')
    account = 'ada'
    access.stop()
    headless.start()
    await settle(2 * HOUR_MS)
    headless.stop()
    expect(cloud.requests).toEqual([])
    expect(auth.fetches).toEqual([])
    expect(connectorCloud.requests).toEqual([])
    expect(wake.dialed).toEqual([])

    access.start()
    await settle()
    expect(cloud.registered).toEqual([
      { v: 1, name: 'Studio Mac', platform: 'darwin', publicKey: server.getE2EEPublicKey() }
    ])
    wake.last?.accept()
    signIn({})
    await settle()
    expect(wake.last?.closed).toBe(true)
    const before = cloud.requests.length
    await settle(2 * HOUR_MS)
    expect(cloud.requests).toHaveLength(before)
    signIn()
    await settle()
    expect(cloud.requests).toHaveLength(before + 1)
  })

  it('registers every three minutes on one socket, and backs off quietly when the cloud is gone', async () => {
    const warn = vi.spyOn(console, 'warn')
    const error = vi.spyOn(console, 'error')
    signIn()
    access.start()
    await settle()
    wake.last?.accept()
    await settle(MINUTE_MS)
    let before = registers()
    await settle(HOUR_MS)
    expect(registers() - before).toBe(20)
    expect(wake.dialed).toHaveLength(1)

    cloud.serves = false
    await settle(10 * MINUTE_MS)
    before = registers()
    await settle(HOUR_MS)
    expect(registers() - before).toBe(6)
    expect(wake.last?.closed).toBe(true)

    cloud.serves = true
    await settle(10 * MINUTE_MS)
    cloud.online = false
    before = registers()
    await settle(HOUR_MS)
    expect(registers() - before).toBeLessThanOrEqual(11)

    publishSystemSuspend()
    await settle(10 * MINUTE_MS)
    before = registers()
    cloud.online = true
    publishSystemResume()
    await settle()
    expect(registers() - before).toBe(1)
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  it.each(['online', 'serves'] as const)(
    'keeps its backoff with %s false, however often the wake socket comes back',
    async (lost) => {
      signIn()
      access.start()
      await settle()
      wake.last?.accept()
      await settle(MINUTE_MS)
      // Sharing holds the same socket, so it stays when the computers route is gone.
      await connector.invites.readShares(SHARES, z.object({}))
      cloud[lost] = false
      await settle(20 * MINUTE_MS)
      const before = registers()
      for (let flap = 0; flap < 20; flap++) {
        wake.last?.end(1006)
        await settle(MINUTE_MS)
        wake.last?.accept()
        await settle(MINUTE_MS)
      }
      expect(wake.dialed.length).toBeGreaterThan(15)
      expect(registers() - before).toBeLessThanOrEqual(6)
    }
  )

  it('is back soon after sleep when the network comes up just after its first try', async () => {
    signIn()
    access.start()
    await settle()
    wake.last?.accept()
    await settle(MINUTE_MS)
    publishSystemSuspend()
    cloud.online = false
    wake.last?.end(1006)
    await settle(10 * MINUTE_MS)
    publishSystemResume()
    await settle(5_000)
    cloud.online = true
    const before = cloud.registered.length
    wake.last?.accept()
    await settle(16_000)
    expect(cloud.registered.length - before).toBe(1)
  })

  it('hears a reopened socket soon after the wall clock steps forward', async () => {
    signIn()
    access.start()
    await settle()
    wake.last?.accept()
    await settle(MINUTE_MS)
    vi.setSystemTime(Date.now() + HOUR_MS)
    wake.last?.end(1006)
    await settle(2_000)
    const before = registers()
    wake.last?.accept()
    await settle(16_000)
    expect(registers() - before).toBe(1)
  })

  it('hears a phone at once after the wall clock steps, or sleep ran past the next call', async () => {
    signIn()
    access.start()
    await settle()
    wake.last?.accept()
    await settle(MINUTE_MS)
    vi.setSystemTime(Date.now() + HOUR_MS)
    cloud.asks = [ask()]
    await wakeUp()
    expect(cloud.answers).toHaveLength(1)

    // The clock ran on while asleep; the timer didn't.
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + HOUR_MS)
    const before = registers()
    publishSystemResume()
    await settle()
    clock.mockRestore()
    expect(registers() - before).toBe(1)
  })

  it('opens no socket when it is turned off while the socket’s token is on its way', async () => {
    let give = () => {}
    const atOnce = freshWakeToken
    // Only the first waits: a socket that is wrongly wanted would get its token and dial.
    freshWakeToken = () => {
      freshWakeToken = atOnce
      return new Promise((resolve) => {
        give = () => void atOnce().then(resolve)
      })
    }
    signIn()
    access.start()
    await settle()
    expect(cloud.registered).toHaveLength(1)
    signIn({})
    await settle()
    give()
    await settle(MINUTE_MS)
    expect(wake.dialed).toEqual([])
  })

  it('uses the connector’s own connection while one runs, and keeps the socket when only sharing stops', async () => {
    signIn()
    access.start()
    await settle()
    wake.last?.accept()
    connector.invites.releaseShares()
    expect(wake.last?.closed).toBe(false)
    // Its share list isn't told of changes on a socket held for phones alone.
    expect(connector.invites.up).toBe(false)

    machine.wanted = true
    machine.inputsChanged()
    await settle()
    expect(wake.last?.closed).toBe(true)
    cloud.asks = [ask()]
    const dialed = wake.dialed.length
    connector.invites.sharesChanged()
    await settle()
    expect(cloud.answers).toHaveLength(1)
    // The computers routes take only the sign-in's own token, whoever holds the socket.
    for (const { token, machineId } of cloud.requests) {
      expect([token, machineId]).toEqual(['Bearer sign-in-token', 'machine-id-000001'])
    }
    expect(wake.dialed).toHaveLength(dialed)
  })
})

describe('a phone that asks to open this computer', () => {
  const start = async () => {
    signIn()
    access.start()
    await settle()
    wake.last?.accept()
    await settle()
  }

  it.each(['automatic', 'local-only'] as const)(
    'gets a code only it can read, and leaves the %s code on screen valid',
    async (connectionMode) => {
      const show = () =>
        server.createMobilePairingOffer({
          connectionMode,
          offerTtlMs: 10 * MINUTE_MS,
          exposure: 'as-bound'
        })
      const shown = await show()
      const qr = shown.available ? decodePairingOffer(shown.pairingUrl) : null
      await start()
      cloud.asks = [ask()]
      await wakeUp()

      const code = opened()
      expect(code).toMatchObject({ scope: 'mobile', publicKeyB64: server.getE2EEPublicKey() })
      expect(code?.relay?.relayHostId).toBe(RELAY_HOST_ID)
      expect(opened(0, nacl.box.keyPair().secretKey)).toBeNull()
      expect(opened(0, phone.secretKey, 'open-2')).toBeNull()
      expect(JSON.stringify(cloud.answers)).not.toContain(code?.deviceToken)

      // The next call no longer lists the request; the phone may not have connected yet.
      await wakeUp()
      const registry = server.getDeviceRegistry()!
      expect(registry.validateToken(code!.deviceToken)?.name).toBe("Ada's iPhone")
      expect(code!.pairedDeviceId).not.toBe(qr!.pairedDeviceId)
      expect(registry.validateToken(qr!.deviceToken)?.deviceId).toBe(qr!.pairedDeviceId)
      // Settings asks again for its code: the same one, and the phone's still works.
      const again = await show()
      expect(again.available && again.deviceId).toBe(qr!.pairedDeviceId)
      expect(registry.validateToken(code!.deviceToken)).not.toBeNull()
    }
  )

  it('does not cancel a code being made for the screen, or be cancelled by it', async () => {
    await start()
    cloud.asks = [ask(), ask({ requestId: 'open-2' })]
    let shown: ReturnType<OrcaRuntimeRpcServer['createMobilePairingOffer']> | null = null
    onMint = () => {
      shown ??= server.createMobilePairingOffer({
        connectionMode: 'automatic',
        offerTtlMs: 10 * MINUTE_MS,
        exposure: 'as-bound'
      })
    }
    await wakeUp()
    expect(await shown).toMatchObject({ available: true })
    expect(cloud.answers.map(({ answer }) => answer.state)).toEqual(['opened', 'opened'])
    expect(rows()).toHaveLength(3)
  })

  it('sends one request the same code again rather than making another', async () => {
    cloud.keepsAsks = true
    await start()
    cloud.asks = [ask()]
    await wakeUp()
    await wakeUp()
    expect(cloud.answers).toHaveLength(2)
    expect(cloud.answers[1]).toEqual(cloud.answers[0])
    expect(rows()).toHaveLength(1)
  })

  it.each([429, 503])('is answered within its two minutes after a %s', async (status) => {
    await start()
    cloud.answerStatus = status
    cloud.asks = [ask()]
    await wakeUp()
    cloud.answerStatus = 204
    await settle(11_000)
    expect(cloud.answers).toHaveLength(2)
    expect(cloud.asks).toEqual([])
    expect(rows()).toHaveLength(1)
  })

  it('is told when its code can’t be made, and the next phone is still answered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await start()
    vi.spyOn(server, 'createAccountPhoneOffer').mockRejectedValueOnce(new Error('disk full'))
    cloud.asks = [ask({ requestId: 'open-0' }), ask()]
    await wakeUp()
    expect(cloud.answers.map(({ id }) => id)).toEqual(['open-0', 'open-1'])
    expect(cloud.answers[0].answer).toEqual({ v: 1, state: 'refused', reason: 'failed' })
    expect(opened(1)).not.toBeNull()
    expect(cloud.asks).toEqual([])
    warn.mockRestore()
  })

  it('leaves no code behind when the cloud refuses the answer, drops the request or rules change', async () => {
    await start()
    cloud.answerStatus = 409
    cloud.asks = [ask()]
    await wakeUp()
    expect(cloud.answers).toHaveLength(1)
    expect(rows()).toEqual([])

    cloud.answerStatus = 429
    cloud.asks = [ask({ requestId: 'dropped' })]
    await wakeUp()
    expect(rows()).toHaveLength(1)
    cloud.asks = []
    await settle(11_000)
    expect(rows()).toEqual([])

    cloud.asks = [ask({ requestId: 'signed-out' })]
    await wakeUp()
    expect(rows()).toHaveLength(1)
    signIn({})
    await settle()
    expect(rows()).toEqual([])
  })

  it('keeps a code the phone may have when only the reply was lost, until its time is up', async () => {
    await start()
    cloud.losesReply = true
    cloud.asks = [ask()]
    await wakeUp()
    const code = opened()
    cloud.losesReply = false
    // Asked again it would be closed: the first answer landed.
    await settle(11_000)
    expect(cloud.answers).toHaveLength(1)
    const works = () => server.getDeviceRegistry()?.validateToken(code!.deviceToken) !== null
    expect(works()).toBe(true)
    // Past the request's two minutes, inside the minute after: a call then leaves the code alone.
    await settle(2 * MINUTE_MS)
    await wakeUp()
    expect(works()).toBe(true)
    // The next call is due when that minute ends, not three minutes on.
    await settle(MINUTE_MS)
    expect(rows()).toEqual([])
  })

  it('is refused, with no code made, for another account, once removed, and under the company rule', async () => {
    await start()
    cloud.removed = ['rtf_lost']
    cloud.asks = [
      ask({ requestId: 'other', phonePass: pass({ sub: 'bob' }) }),
      ask({ requestId: 'lost', phonePass: pass({ sid: 'rtf_lost' }) }),
      ask({ requestId: 'late', expiresAt: Date.now() })
    ]
    await wakeUp()
    signIn({ [ORCA_CLOUD_PHONE_SIGN_IN_FLAG]: true, 'relay.use': false })
    cloud.asks = [ask({ requestId: 'ruled' })]
    await settle()
    expect(cloud.answers).toEqual([
      { id: 'other', answer: { v: 1, state: 'refused', reason: 'not_this_account' } },
      { id: 'lost', answer: { v: 1, state: 'refused', reason: 'phone_removed' } },
      { id: 'ruled', answer: { v: 1, state: 'refused', reason: 'company_rule' } }
    ])
    expect(cloud.registered.at(-1)?.unavailable).toBe('company_rule')
    expect(rows()).toEqual([])
  })

  it('gets nothing, and leaves no code behind, when this computer signs out while making it', async () => {
    await start()
    cloud.asks = [ask()]
    onMint = () => {
      account = null
      observeActiveTeamSession(root, profile.id, undefined)
    }
    await wakeUp()
    expect(cloud.answers).toEqual([])
    expect(rows()).toEqual([])
  })

  const hmacPass = (): string => {
    const signed = pass({}, firstKey, { alg: 'HS256', kid: 'key-1' })
      .split('.')
      .slice(0, 2)
      .join('.')
    const secret = firstKey.publicKey.export({ type: 'spki', format: 'pem' })
    return `${signed}.${createHmac('sha256', secret).update(signed).digest('base64url')}`
  }
  const unsigned = (): string =>
    `${pass({}, firstKey, { alg: 'none', kid: 'key-1' }).split('.').slice(0, 2).join('.')}.`
  const altered = (): string => {
    const [head, , signature] = pass({ sub: 'bob' }).split('.')
    return `${head}.${pass().split('.')[1]}.${signature}`
  }
  const HOUR_S = 60 * 60
  const nowS = () => Math.floor(Date.now() / 1000)
  it.each<[string, () => string | undefined, string]>([
    ['missing', () => undefined, 'bad_pass'],
    ['not a pass', () => 'a.b.c', 'bad_pass'],
    ['signed by someone else', () => pass({}, { ...secondKey, kid: 'key-1' }), 'bad_pass'],
    ['changed after signing', altered, 'bad_pass'],
    ['unsigned', unsigned, 'bad_pass'],
    ['signed with the published key as a secret', hmacPass, 'bad_pass'],
    ['signed by an unpublished key', () => pass({}, secondKey), 'bad_pass'],
    ['from another issuer', () => pass({ iss: 'https://other.example.test' }), 'bad_pass'],
    ['made for something else', () => pass({ aud: 'orca-connector-wake' }), 'bad_pass'],
    ['made for another purpose', () => pass({ purpose: 'connector-wake' }), 'bad_pass'],
    ['dated ahead', () => pass({ iat: nowS() + 600, exp: nowS() + HOUR_S }), 'bad_pass'],
    ['made to last too long', () => pass({ exp: nowS() + 4 * HOUR_S }), 'bad_pass'],
    ['expired', () => pass({ iat: nowS() - HOUR_S, exp: nowS() - 301 }), 'pass_expired'],
    ['another account’s', () => pass({ sub: 'bob' }), 'not_this_account']
  ])('is refused, with no code made, when its pass is %s', async (_name, made, reason) => {
    await start()
    // Whatever Orca Cloud says of it.
    cloud.asks = [ask({ phonePass: made() })]
    await wakeUp()
    expect(cloud.answers).toEqual([{ id: 'open-1', answer: { v: 1, state: 'refused', reason } }])
    expect(rows()).toEqual([])
  })

  it('is the phone its pass names, whatever Orca Cloud claims, and no other can read its code', async () => {
    await start()
    cloud.removed = ['rtf_lost']
    cloud.asks = [ask({ accountId: 'bob', sessionId: 'rtf_lost', sealKey: b64(thief.publicKey) })]
    await wakeUp()
    expect(opened(0, thief.secretKey)).toBeNull()
    expect(opened()).not.toBeNull()
  })

  it('follows the sign-in service to a new signing key, and drops the one it withdrew', async () => {
    await start()
    cloud.asks = [ask()]
    await wakeUp()
    auth.published = [secondKey]
    await settle(2 * MINUTE_MS)
    cloud.asks = [
      ask({ requestId: 'new-key', phonePass: pass({}, secondKey) }),
      ask({ requestId: 'old-key' })
    ]
    await wakeUp()
    expect(cloud.answers.map(({ id, answer }) => [id, answer.state])).toEqual([
      ['open-1', 'opened'],
      ['new-key', 'opened'],
      ['old-key', 'refused']
    ])
  })

  it.each([-6, 6])('is judged on the sign-in service’s clock, here %i hours off', async (hours) => {
    auth.ahead = hours * HOUR_MS
    await start()
    const servedAt = Math.floor((Date.now() + auth.ahead) / 1000)
    cloud.asks = [
      ask(),
      ask({
        requestId: 'old',
        phonePass: pass({ iat: servedAt - HOUR_S, exp: servedAt - 301 })
      })
    ]
    await wakeUp()
    expect(opened()).not.toBeNull()
    expect(cloud.answers[1].answer).toMatchObject({ state: 'refused', reason: 'pass_expired' })
  })

  it('waits while the keys can’t be fetched, and is let in on keys held through an outage', async () => {
    auth.online = false
    await start()
    cloud.asks = [ask(), ask({ requestId: 'also-waiting' })]
    await wakeUp()
    expect(cloud.answers).toEqual([])
    expect(rows()).toEqual([])
    expect(auth.fetches).toHaveLength(1)
    cloud.asks = [ask()]
    auth.online = true
    await settle(11_000)
    expect(opened()).not.toBeNull()

    auth.online = false
    await settle(2 * HOUR_MS)
    cloud.asks = [ask({ requestId: 'open-2' })]
    await wakeUp()
    expect(opened(1, phone.secretKey, 'open-2')).not.toBeNull()
  })

  it('is refused when its pass runs out while the keys are being fetched again', async () => {
    await start()
    const short = pass({ exp: Math.floor(Date.now() / 1000) + 3700 })
    cloud.asks = [ask({ phonePass: short })]
    await wakeUp()
    await settle(HOUR_MS + 6 * MINUTE_MS)
    auth.online = false
    auth.beforeAnswer = () => vi.setSystemTime(Date.now() + 2 * MINUTE_MS)
    cloud.asks = [ask({ requestId: 'open-2', phonePass: short })]
    await wakeUp()
    expect(cloud.answers.slice(1)).toEqual([
      { id: 'open-2', answer: { v: 1, state: 'refused', reason: 'pass_expired' } }
    ])
    expect(rows()).toHaveLength(1)
  })

  it('is refused when its pass runs out while its code is being made', async () => {
    await start()
    onMint = () => vi.setSystemTime(Date.now() + 10 * MINUTE_MS)
    cloud.asks = [ask({ phonePass: pass({ exp: Math.floor(Date.now() / 1000) + 60 }) })]
    await wakeUp()
    expect(cloud.answers.map(({ answer }) => answer)).toEqual([
      { v: 1, state: 'refused', reason: 'pass_expired' }
    ])
    expect(rows()).toEqual([])
  })

  it('never gets, or passes on, a code made for another phone under the same request', async () => {
    cloud.keepsAsks = true
    await start()
    cloud.answerStatus = 429
    cloud.asks = [ask()]
    await wakeUp()
    cloud.answerStatus = 204
    const other = pass({ sid: 'rtf_second', phoneKey: b64(thief.publicKey) })
    cloud.asks = [ask({ phonePass: other })]
    await wakeUp()
    expect(cloud.answers[1].answer).toEqual({ v: 1, state: 'refused', reason: 'bad_pass' })
    expect(rows()).toEqual([])
  })

  it('asks the sign-in service at most once a minute, however many bad passes arrive', async () => {
    await start()
    for (let index = 0; index < 20; index++) {
      cloud.asks = [ask({ requestId: `bad-${index}`, phonePass: pass({}, secondKey) })]
      await wakeUp()
    }
    expect(cloud.answers).toHaveLength(20)
    expect(auth.fetches).toEqual([`${AUTH}/.well-known/jwks.json`])
  })
})
