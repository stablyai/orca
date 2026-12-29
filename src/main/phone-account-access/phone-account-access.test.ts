// A signed-in computer and Orca Cloud, through the real connector link, pairing code maker and device
// list; the cloud is a fake that holds this computer to the contract's own schemas.
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ComputerOpenAnswerSchema,
  ComputerRegisterRequestSchema,
  ComputerRegisterSchema
} from '../../../cloud/packages/connector-contract/src/computer-messages'
import { openComputerCode } from '../../shared/bots/sharing/bot-team-share-seal'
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
import { publishSystemResume } from '../power/system-power-lifecycle'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { AccountPhonesStore } from './account-phones-store'
import { leaveAccount } from './leave-account'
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
  registered: Map<string, ReturnType<typeof ComputerRegisterRequestSchema.parse>>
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
    const user = headers.get('authorization')?.replace(/^Bearer /, '')
    if (!user) {
      return new Response(null, { status: 401 })
    }
    cloud.registered.set(user, ComputerRegisterRequestSchema.parse(body))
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

function signIn(
  flags: Record<string, boolean> = { [ORCA_CLOUD_PHONE_SIGN_IN_FLAG]: true },
  signedIn = identity
): void {
  observeActiveTeamSession(root, profile.id, {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: NOW + HOUR_MS,
    identity: signedIn,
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
    registered: new Map(),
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
      call: async (operation) =>
        account
          ? { status: 'ok', value: await operation(account) }
          : { status: 'reconnect-required' },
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
  async function holdDeparture() {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const departing = leaveAccount(
      root,
      { apiBaseUrl: AUTH },
      identity,
      {
        accessToken: identity.userId,
        refreshToken: 'previous',
        expiresAt: NOW + HOUR_MS,
        capabilities: { flags: { [ORCA_CLOUD_PHONE_SIGN_IN_FLAG]: true }, refreshedAt: NOW }
      },
      async (_input, init) => {
        const user = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '')
        started.resolve()
        await release.promise
        if (user) {
          cloud.registered.delete(user)
        }
        return new Response(null, { status: 204 })
      }
    )
    await started.promise
    return async () => {
      release.resolve()
      await departing
    }
  }

  it('keeps the computer listed when a previous sign-out finishes after signing back in', async () => {
    const finishDeparture = await holdDeparture()
    signIn()
    access.start()
    await settle()
    expect(cloud.registered.has('ada')).toBe(false)
    await finishDeparture()
    await settle()
    expect(cloud.registered.get('ada')?.name).toBe('Studio Mac')
  })

  it('registers another account without waiting for the previous account to leave', async () => {
    const finishDeparture = await holdDeparture()
    try {
      signIn()
      access.start()
      await settle()
      expect(cloud.registered.size).toBe(0)
      account = 'bob'
      connector.accountChanged()
      const bob = {
        ...identity,
        userId: 'bob',
        cloudProfileId: 'cp-bob',
        email: 'bob@example.test'
      }
      initializeActiveTeamProfile(root, { ...profile, cloud: bob })
      signIn(undefined, bob)
      await settle(1)
      expect(cloud.registered.get('bob')?.name).toBe('Studio Mac')
    } finally {
      await finishDeparture()
    }
    await settle()
    expect([...cloud.registered.keys()]).toEqual(['bob'])
    expect(cloud.registered.get('bob')?.name).toBe('Studio Mac')
  })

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
    expect([...cloud.registered.values()]).toEqual([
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
    expect(cloud.registered.get('ada')?.unavailable).toBe('company_rule')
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
})
