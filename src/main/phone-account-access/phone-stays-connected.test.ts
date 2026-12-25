// A phone that a computer opened by sign-in, over real encrypted connections and real signatures: how
// long it stays connected, beside one paired by QR code. Orca Cloud is a stand-in.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as realDelay } from 'node:timers/promises'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import type { WebSocket } from 'ws'
import type { Bot } from '../../shared/bot-types'
import { ShareAcceptDelivery } from '../../shared/connector-share-contract'
import { acceptBotShare } from '../bots/sharing/bot-team-share-deliveries'
import { withTeamSharingOn } from '../bots/team-share/team-sharing-switch.test-fixture'
import { DeliverAgainError } from '../connector-cloud/connector-deliver-again'
import { openBotTeamShareOffer, openComputerCode } from '../../shared/bots/bot-team-share-seal'
import {
  THIS_COMPUTER_PATH,
  type ComputerOpenAnswer,
  type PendingComputerOpen
} from '../../shared/connector-computer-contract'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_PHONE_SIGN_IN_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { RemoteRuntimeSharedControlConnection } from '../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { pairedRuntimeConnectionFromOffer } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import { decodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'
import type { DesktopPairingNotification } from '../../shared/remote-runtime/pairing/desktop-pairing-notification'
import type { InviteWakeEvent } from '../connector-cloud/connector-invite-wake'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { RelayRevokeOutbox } from '../runtime/mobile-cloud-relay/pairing/relay-revoke-outbox'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotShareDeviceStore } from '../runtime/rpc/server/pairing/bot-share-device-store'
import { normalizeLoadedDeviceRow } from '../runtime/rpc/server/pairing/device-registry-row-validation'
import { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { dialAsDevice } from './device-key-socket.test-fixture'
import { AccountPhonesStore } from './account-phones-store'
import { SignedInPhones } from './signed-in-phones'
import { PhoneAccountAccess } from './phone-account-access'
import { PhonePassVerifier } from './phone-pass-verifier'
import { relayPairingStandIn } from './relay-pairing.test-fixture'
import { TeammatePhones } from './teammate-phones'
import {
  AUTH,
  auth,
  authFetch,
  b64,
  pass,
  phone,
  resetAuth,
  secondKey,
  thief
} from './phone-pass.test-fixture'

const NOW = 1_800_000_000_000
const MINUTE_MS = 60_000
type PairingOffer = NonNullable<ReturnType<typeof decodePairingOffer>>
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
let accessWith: (phones: SignedInPhones) => PhoneAccountAccess
let asks: PendingComputerOpen[]
let removed: string[]
let removedTeammates: unknown
let answers: ComputerOpenAnswer[]
let linked: string | null
let email: { works: boolean; asked: string[] }
let signOut: { works: boolean; asked: string[] }
let wake: (event: InviteWakeEvent) => void

function signIn(flags: Record<string, boolean> = { [ORCA_CLOUD_PHONE_SIGN_IN_FLAG]: true }): void {
  observeActiveTeamSession(root, profile.id, {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: NOW + MINUTE_MS,
    identity,
    capabilities: { flags, refreshedAt: NOW }
  })
}

const signedInPhones = (): SignedInPhones =>
  new SignedInPhones({
    store: new AccountPhonesStore(root),
    signedInAccount: () => linked,
    signOutPhone: async (sessionId) => {
      signOut.asked.push(sessionId)
      return signOut.works
    },
    reportOpened: async (sessionId) => {
      email.asked.push(sessionId)
      return email.works
    },
    endPhones: (sessionIds) => server.endAccountPhones(sessionIds),
    forgetPhones: (kept) => server.forgetAccountPhones(kept)
  })

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-phone-connected-'))
  const runtime = new OrcaRuntimeService()
  server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: root,
    enableWebSocket: true,
    wsPort: 0,
    pinnedBindHost: '127.0.0.1'
  })
  await server.start()
  server.setMobileRelayPairingProvider(relayPairingStandIn)
  // Read before the clock is faked, which a real file does not wait for.
  const phones = signedInPhones()
  await phones.load()
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    now: NOW
  })
  resetAuth()
  linked = 'ada'
  email = { works: true, asked: [] }
  signOut = { works: true, asked: [] }
  asks = []
  removed = []
  removedTeammates = undefined
  answers = []
  initializeActiveTeamProfile(root, profile)
  const cloud = {
    signedInAccount: () => 'ada',
    invites: {
      listen: (listener: typeof wake) => {
        wake = listener
        return () => {}
      },
      offerComputers: async () => {},
      releaseComputers: () => {},
      callComputers: async (path: string, body: ComputerOpenAnswer, schema: z.ZodType) => {
        if (path !== THIS_COMPUTER_PATH) {
          answers.push(body)
          asks = []
          return { ok: true, value: schema.parse(undefined) }
        }
        const value = {
          v: 1,
          serverNow: Date.now(),
          openRequests: asks,
          removedSessionIds: removed,
          removedShareSessionIds: removedTeammates
        }
        return { ok: true, value: schema.parse(value) }
      }
    }
  }
  const passes = new PhonePassVerifier({ origin: AUTH, fetchImpl: authFetch })
  accessWith = (kept) =>
    new PhoneAccountAccess({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: it only calls what the stand-in has.
      cloud: cloud as unknown as ConstructorParameters<typeof PhoneAccountAccess>[0]['cloud'],
      kind: 'desktop',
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
      discardCode: (deviceId) => server.discardPendingMobilePairingDevice(deviceId),
      endPhones: () => server.endAccountPhones(),
      linkedAccount: () => linked,
      phones: kept
    })
  access = accessWith(phones)
  runtime.phoneAccess = access
})

afterEach(async () => {
  access.stop()
  vi.useRealTimers()
  await server.stop()
  rmSync(root, { recursive: true, force: true })
})

describe('a phone opened by sign-in, once connected', () => {
  const clients: RemoteRuntimeSharedControlConnection[] = []
  afterEach(() => clients.splice(0).forEach((client) => client.close()))

  /** Lets sockets work, which the fake clock doesn't drive. */
  const io = async (until: () => boolean) => {
    for (let turn = 0; turn < 2_000 && !until(); turn++) {
      await realDelay(1)
    }
  }
  const later = async (ms: number) => {
    for (let left = ms; left > 0; left -= MINUTE_MS / 2) {
      await vi.advanceTimersByTimeAsync(Math.min(left, MINUTE_MS / 2))
      // Heartbeats are answered in between, so nothing else closes a connection.
      await realDelay(2)
    }
  }
  const register = async () => {
    wake('shares-changed')
    await later(1_000)
  }
  /** Connects over the real encrypted socket, with a stream open as a terminal's is. */
  const connect = async (offer: PairingOffer | null) => {
    const { relay: _relay, ...direct } = offer!
    const client = new RemoteRuntimeSharedControlConnection(
      pairedRuntimeConnectionFromOffer(direct)
    )
    clients.push(client)
    const call = async (method: string, params: unknown = null) => {
      const reply = await client.request(method, params, 5_000)
      return reply.ok ? reply.result : reply.error.code
    }
    return {
      call,
      status: async () => (typeof (await call('status.get')) === 'object' ? 'ok' : 'refused'),
      renew: (phonePass: string) => call('pairing.renewPhonePass', { phonePass }),
      watch: async () => {
        const stream = { events: 0, ended: false }
        await client.subscribe('runtime.clientEvents.subscribe', null, 5_000, {
          onResponse: () => stream.events++,
          onError: () => (stream.ended = true),
          onClose: () => (stream.ended = true)
        })
        await io(() => stream.events > 0)
        return stream
      }
    }
  }
  let code: PairingOffer | null
  const openAsk = (): PendingComputerOpen => ({
    requestId: 'open-1',
    accountId: 'ada',
    sessionId: 'rtf_phone',
    sealKey: b64(phone.publicKey),
    phonePass: pass(),
    expiresAt: Date.now() + 2 * MINUTE_MS
  })
  const codeOf = (requestId: string) =>
    decodePairingOffer(
      openComputerCode(NODE_PAIRED_E2EE_PRIMITIVES, {
        sealSecretKey: phone.secretKey,
        sealed: answers[0].state === 'opened' ? answers[0].sealedCode : '',
        requestId
      })!
    )
  const openPhone = async () => {
    signIn()
    access.start()
    asks = [openAsk()]
    await register()
    code = codeOf('open-1')
    return await connect(code)
  }
  const qrPhone = async () => {
    const shown = await server.createMobilePairingOffer({
      connectionMode: 'local-only',
      exposure: 'as-bound'
    })
    return await connect(shown.available ? decodePairingOffer(shown.pairingUrl) : null)
  }

  it('stays connected on newer passes, through an hour without the sign-in service, and closes once none comes', async () => {
    const mine = await openPhone()
    const qr = await qrPhone()
    const terminal = await mine.watch()
    const qrTerminal = await qr.watch()
    await later(55 * MINUTE_MS)
    auth.online = false
    await later(65 * MINUTE_MS)
    expect(await mine.status()).toBe('ok')
    auth.online = true
    expect(await mine.renew(pass())).toEqual({ v: 1, state: 'ok' })
    await later(130 * MINUTE_MS)
    expect(await mine.status()).toBe('ok')
    expect(terminal.ended).toBe(false)

    await later(11 * MINUTE_MS)
    expect(terminal.ended).toBe(true)
    expect(qrTerminal.ended).toBe(false)
    expect(await qr.status()).toBe('ok')
    // The same pairing gets in again once it shows a pass that counts, and until then to nothing else.
    const again = await connect(code)
    expect(await again.call('status.get')).toBe('phone_pass_required')
    expect(await again.renew(pass())).toEqual({ v: 1, state: 'ok' })
    expect(await again.status()).toBe('ok')
  })

  it('is let in again within its pass after a lost connection', async () => {
    const mine = await openPhone()
    expect(await mine.status()).toBe('ok')
    clients.splice(0).forEach((client) => client.close())
    await later(10 * MINUTE_MS)
    expect(await (await connect(code)).status()).toBe('ok')
  })

  it.each<[string, () => string, string]>([
    ['another phone’s', () => pass({ sid: 'rtf_other' }), 'bad_pass'],
    ['for another key', () => pass({ phoneKey: b64(thief.publicKey) }), 'bad_pass'],
    ['forged', () => pass({}, { ...secondKey, kid: 'key-1' }), 'bad_pass'],
    ['another account’s', () => pass({ sub: 'bob' }), 'not_this_account'],
    ['expired', () => pass({ iat: 1, exp: 2 }), 'pass_expired']
  ])(
    'gains no time from a pass that is %s',
    async (_name, made, reason) => {
      const mine = await openPhone()
      const terminal = await mine.watch()
      await later(130 * MINUTE_MS)
      expect(await mine.renew(made())).toEqual({ v: 1, state: 'refused', reason })
      expect(await mine.status()).toBe('ok')
      await later(11 * MINUTE_MS)
      expect(terminal.ended).toBe(true)
    },
    20_000
  )

  it('is cut off at once when removed, even if its cleanup fails, and a phone paired by QR is not', async () => {
    const mine = await openPhone()
    const qr = await qrPhone()
    const terminal = await mine.watch()
    const qrTerminal = await qr.watch()
    const cleanup = vi.spyOn(server, 'endAccountPhones')
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const outbox = vi.spyOn(RelayRevokeOutbox.prototype, 'enqueue').mockImplementation(() => {
      throw new Error('disk full')
    })
    removed = ['rtf_phone']
    await register()
    await io(() => terminal.ended)
    expect(terminal.ended).toBe(true)
    expect(cleanup).toHaveBeenCalledWith(['rtf_phone'])
    expect(server.getDeviceRegistry()!.listDevices()).toHaveLength(2)
    const again = await connect(code)
    expect(await again.status()).toBe('refused')
    expect(await again.renew(pass())).toMatchObject({ reason: 'phone_removed' })

    outbox.mockRestore()
    quiet.mockRestore()
    await register()
    expect(server.getDeviceRegistry()!.listDevices()).toHaveLength(1)
    expect(qrTerminal.ended).toBe(false)
    expect(await qr.status()).toBe('ok')
  })

  it('is cut off when the switch goes off or this computer signs out, and comes back with it', async () => {
    const mine = await openPhone()
    const qr = await qrPhone()
    const terminal = await mine.watch()
    const qrTerminal = await qr.watch()
    signIn({})
    await later(1)
    await io(() => terminal.ended)
    expect(terminal.ended).toBe(true)
    const again = await connect(code)
    expect(await again.renew(pass())).toMatchObject({ reason: 'try_again' })
    expect(await again.status()).toBe('refused')
    signIn()
    await later(1)
    expect(await again.renew(pass())).toEqual({ v: 1, state: 'ok' })
    expect(await again.status()).toBe('ok')
    expect(qrTerminal.ended).toBe(false)
  })

  const rows = () => server.getDeviceRegistry()!.listDevices()
  const rowOfPhone = () => rows().find(({ accountPhone }) => accountPhone)!.deviceId

  it('is cut off for good by Remove while offline, and signed out once that works again', async () => {
    const mine = await openPhone()
    const qr = await qrPhone()
    const terminal = await mine.watch()
    signOut.works = false
    expect(await server.revokeMobileDevice(rowOfPhone())).toEqual({
      revoked: true,
      stillSignedIn: true
    })
    await io(() => terminal.ended)
    expect(terminal.ended).toBe(true)
    expect(rows()).toHaveLength(1)
    // Its pass still counts and Orca Cloud lists nothing, yet it gets no new code.
    asks = [{ ...openAsk(), requestId: 'open-2' }]
    answers = []
    await register()
    expect(answers).toEqual([{ v: 1, state: 'refused', reason: 'phone_removed' }])

    const afterRestart = signedInPhones()
    await afterRestart.load()
    expect(afterRestart.sessionIds()).toEqual(['rtf_phone'])
    signOut = { works: true, asked: [] }
    await register()
    await register()
    expect(signOut.asked).toEqual(['rtf_phone'])
    expect(await qr.status()).toBe('ok')
  })

  it('stays out after a restart, whether it shows its pass or asks for a code first', async () => {
    await openPhone()
    const [row] = rows()
    await server.revokeMobileDevice(row.deviceId)
    access.stop()
    // Not read yet, as after a real start.
    access = accessWith(signedInPhones())
    access.start()
    expect(await access.renew(row.accountPhone!, pass())).toBe('phone_removed')

    access.stop()
    access = accessWith(signedInPhones())
    answers = []
    asks = [{ ...openAsk(), requestId: 'open-2' }]
    access.start()
    await vi.advanceTimersByTimeAsync(1)
    await io(() => answers.length > 0)
    expect(answers).toEqual([{ v: 1, state: 'refused', reason: 'phone_removed' }])
  })

  it('is marked in the list that `orca pair devices` shows', async () => {
    const mine = await openPhone()
    await mine.status()
    await (await qrPhone()).status()
    const { devices } = server['listPairingDevices']()
    expect(devices.map(({ signedIn }) => signedIn).toSorted()).toEqual([true, undefined])
  })

  it('removes a phone paired by QR from this computer only', async () => {
    await openPhone()
    await qrPhone()
    const qr = rows().find(({ accountPhone }) => !accountPhone)!
    expect(await server.revokeMobileDevice(qr.deviceId)).toEqual({ revoked: true })
    expect(signOut.asked).toEqual([])
    expect(rows()).toHaveLength(1)
  })

  it.each([
    ['is signed out', null],
    ['moves to another account', 'bob']
  ])('is taken off this computer when that %s, and a QR phone is not', async (_name, next) => {
    const mine = await openPhone()
    const qr = await qrPhone()
    const terminal = await mine.watch()
    linked = next
    signIn({})
    await later(1)
    await io(() => terminal.ended)
    expect(terminal.ended).toBe(true)
    expect(rows().map(({ accountPhone }) => accountPhone)).toEqual([undefined])
    expect(await qr.status()).toBe('ok')
  })

  it('leaves this computer when Orca Cloud’s full list may have left it out', async () => {
    await openPhone()
    const qr = await qrPhone()
    removed = Array.from({ length: 200 }, (_, index) => `rtf_${index}`)
    await register()
    expect(rows().map(({ accountPhone }) => accountPhone)).toEqual([undefined])
    expect(await qr.status()).toBe('ok')
  })

  it('is reported for the email each time it is let in, until that is done, and a QR phone never', async () => {
    email.works = false
    await (await qrPhone()).status()
    const mine = await openPhone()
    await mine.status()
    expect(email.asked).toEqual(['rtf_phone'])
    await mine.renew(pass({ sid: 'rtf_other' }))
    expect(email.asked).toHaveLength(1)
    await mine.renew(pass())
    await later(MINUTE_MS)
    expect(email.asked).toHaveLength(1)
    email.works = true
    await mine.renew(pass())
    await io(() => email.asked.length > 1)
    expect(email.asked).toHaveLength(2)
    await later(1)
    await mine.renew(pass())
    await (await connect(code)).status()
    expect(email.asked).toEqual(['rtf_phone', 'rtf_phone'])
  })

  it('is told of once, also when it opens this computer again', async () => {
    const told: DesktopPairingNotification[] = []
    server.setOnDesktopPairingNotification((notification) => told.push(notification))
    const mine = await openPhone()
    await mine.status()
    expect(told).toMatchObject([{ kind: 'device-paired', viaAccount: true }])
    server.forgetAccountPhones(null)
    asks = [{ ...openAsk(), requestId: 'open-2' }]
    answers = []
    await register()
    await (await connect(codeOf('open-2'))).status()
    expect(told).toHaveLength(1)
    await (await qrPhone()).status()
    expect(told).toHaveLength(2)
    expect(told[1]).not.toHaveProperty('viaAccount')
  })

  it('stays marked as opened by sign-in when it moves to its own key, and when its record is damaged', async () => {
    await openPhone()
    const registry = server.getDeviceRegistry()!
    const [row] = server.getDeviceRegistry()!.listDevices()
    const moved = registry.forkDeviceKey(row.deviceId, b64(nacl.sign.keyPair().publicKey), 'Phone')
    expect(moved.accountPhone).toEqual({
      accountId: 'ada',
      sessionId: 'rtf_phone',
      phoneKey: b64(phone.publicKey)
    })
    const damaged = normalizeLoadedDeviceRow({ ...row, accountPhone: 'damaged' })
    expect(damaged?.accountPhone).toEqual({ accountId: '', sessionId: '', phoneKey: '' })
    expect(normalizeLoadedDeviceRow({ ...row, accountPhone: undefined })?.accountPhone).toBe(
      undefined
    )
  })

  // Bob's own sign-in on a phone, with no computer of Bob's behind it. This computer is Ada's.
  describe('of a teammate, let into a shared agent', () => {
    withTeamSharingOn()
    const sockets: WebSocket[] = []
    afterEach(() => sockets.splice(0).forEach((socket) => socket.terminate()))
    afterEach(() => vi.restoreAllMocks())
    const share = { kind: 'account', shareId: 'share-bob', accountId: 'bob', name: 'Bob' }
    beforeEach(() => {
      const bot = {
        id: 'agent-1',
        shares: [share, { ...share, shareId: 'share-ada', accountId: 'ada' }].map((each) => ({
          ...each,
          email: `${each.accountId}@example.test`,
          addedAt: 1,
          acceptedAt: 1
        }))
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the share checks read only a bot's id and shares.
      vi.spyOn(server['runtime'].bots, 'list').mockReturnValue([bot] as unknown as Bot[])
    })
    const bobs = (over: Record<string, unknown> = {}) =>
      pass({ sub: 'bob', sid: 'rtf_bob', ...over })
    const shared = () => server.getBotShareDevices()!
    const signInsLeft = () =>
      shared()
        .list()
        .map((row) => row.accountPhone?.sessionId ?? row.scope)

    /** The accept as Orca Cloud hands it over; answers with the device it made. */
    const accept = async (asked: object, key = nacl.sign.keyPair()) => {
      let sealed = ''
      const delivery = ShareAcceptDelivery.parse({
        kind: 'share_accept',
        deliveryId: 'accept-1',
        expiresAt: 1,
        conversation: { source: 'orca', externalId: 'share-bob' },
        shareId: 'share-bob',
        botId: 'agent-1',
        accountId: 'bob',
        devicePublicKey: b64(key.publicKey),
        sealKey: b64(phone.publicKey),
        ...asked
      })
      await acceptBotShare(
        {
          bots: server['runtime'].bots,
          mintOffer: (ask) => server.mintBotShareOffer(ask),
          revokeDevices: async () => true,
          putOffer: async (_bot, _share, { sealedOffer }) => {
            sealed = sealedOffer
            return { ok: true }
          }
        },
        delivery
      )
      const { deviceId } = openBotTeamShareOffer(NODE_PAIRED_E2EE_PRIMITIVES, {
        sealSecretKey: phone.secretKey,
        sealed,
        expect: { botId: 'agent-1' }
      })!
      const reach = async () => {
        const shown = await server.createMobilePairingOffer({
          connectionMode: 'local-only',
          exposure: 'as-bound'
        })
        const { endpoint } = decodePairingOffer(shown.available ? shown.pairingUrl : '')!
        const hostKey = server.getE2EEPublicKey()!
        const phoneSocket = await dialAsDevice({ endpoint, hostKey, deviceId, key, io })
        sockets.push(phoneSocket.socket)
        return phoneSocket
      }
      return { deviceId, reach }
    }
    const acceptPhone = (over: Record<string, unknown> = {}, key?: nacl.SignKeyPair) =>
      accept({ phone: true, phonePass: bobs(over) }, key)
    /** The connections open now, by device. */
    const connected = () => {
      const open: string[] = []
      server['mobileSocketWiring']!.closeSockets((socket) => {
        open.push(socket.device.deviceId)
        return false
      })
      return open
    }

    it.each<[string, () => object, string]>([
      ['no pass', () => ({}), 'bad_pass'],
      ['another account’s pass', () => ({ phonePass: bobs({ sub: 'eve' }) }), 'not_this_account'],
      [
        'a pass for another key',
        () => ({ phonePass: bobs({ phoneKey: b64(thief.publicKey) }) }),
        'bad_pass'
      ],
      [
        'a forged pass',
        () => ({ phonePass: pass({ sub: 'bob' }, { ...secondKey, kid: 'key-1' }) }),
        'bad_pass'
      ],
      ['a pass that ran out', () => ({ phonePass: bobs({ iat: 1, exp: 2 }) }), 'pass_expired']
    ])('is refused with %s, and gets no record', async (_name, asked, reason) => {
      await expect(accept({ phone: true, ...asked() })).rejects.toThrow(reason)
      expect(shared().list()).toEqual([])
    })

    it('is asked again later while its pass can’t be checked, and refused once its sign-in ended', async () => {
      auth.online = false
      await expect(acceptPhone()).rejects.toThrow(DeliverAgainError)
      auth.online = true
      await later(MINUTE_MS)
      signIn()
      access.start()
      removedTeammates = ['rtf_bob']
      await register()
      await expect(acceptPhone()).rejects.toThrow('phone_removed')
      expect(shared().list()).toEqual([])
    })

    it('stays in only on newer passes, with this computer’s own phone switch off, also after a restart', async () => {
      const { deviceId, reach } = await acceptPhone()
      const mine = await reach()
      expect(await mine.status()).toBe('ok')
      await later(130 * MINUTE_MS)
      expect(await mine.renew(bobs({ sub: 'eve' }))).toMatchObject({ reason: 'not_this_account' })
      expect(await mine.renew(bobs({ sid: 'rtf_other' }))).toMatchObject({ reason: 'bad_pass' })
      expect(await mine.renew(bobs())).toEqual({ v: 1, state: 'ok' })
      await later(130 * MINUTE_MS)
      expect(connected()).toEqual([deviceId])
      expect(await mine.status()).toBe('ok')
      await later(11 * MINUTE_MS)
      expect(connected()).toEqual([])

      const again = await reach()
      expect(await again.call('status.get')).toBe('phone_pass_required')
      expect(await again.renew(bobs())).toEqual({ v: 1, state: 'ok' })
      expect(await again.status()).toBe('ok')
      expect(await again.call('repo.list')).toBe('forbidden')

      // A host that has just started holds no pass.
      const restarted = new OrcaRuntimeRpcServer({ runtime: server['runtime'], userDataPath: root })
      restarted['loadPairingIdentity']()
      const { accountPhone } = restarted.getBotShareDevices()!.get(deviceId)!
      expect(accountPhone).toEqual({
        accountId: 'bob',
        sessionId: 'rtf_bob',
        phoneKey: b64(phone.publicKey)
      })
      expect(restarted['teammateDevices'].phones.refuses(accountPhone, 'status.get')).toBe(true)
    })

    it('is cut off and deleted when its sign-in ends, and nothing else is', async () => {
      const own = await openPhone()
      const ended = await acceptPhone()
      const second = await acceptPhone({ sid: 'rtf_second' })
      const computer = await accept({})
      const [mine, other, desk] = [
        await ended.reach(),
        await second.reach(),
        await computer.reach()
      ]
      expect([await mine.status(), await other.status(), await desk.status()]).toEqual([
        'ok',
        'ok',
        'ok'
      ])
      removedTeammates = ['rtf_bob']
      await register()
      await io(() => !connected().includes(ended.deviceId) && shared().list().length === 2)
      expect(connected()).not.toContain(ended.deviceId)
      expect(signInsLeft()).toEqual(['rtf_second', 'runtime'])
      expect(connected()).toEqual(expect.arrayContaining([second.deviceId, computer.deviceId]))
      expect([await other.status(), await desk.status(), await own.status()]).toEqual([
        'ok',
        'ok',
        'ok'
      ])
      expect((await ended.reach()).signedIn).toBe(false)
    })

    it('ends by pass time alone without a list, and the owner’s phone and the computer stay', async () => {
      const own = await openPhone()
      expect(await own.status()).toBe('ok')
      const phoneOf = await acceptPhone()
      const computer = await accept({})
      await phoneOf.reach()
      const desk = await computer.reach()
      await register()
      expect(connected()).toContain(phoneOf.deviceId)
      await later(100 * MINUTE_MS)
      await own.renew(pass())
      await later(45 * MINUTE_MS)
      expect(connected()).not.toContain(phoneOf.deviceId)
      expect(connected()).toHaveLength(2)
      expect([await desk.status(), await own.status()]).toEqual(['ok', 'ok'])
      expect(signInsLeft()).toEqual(['rtf_bob', 'runtime'])
      // An answer without the list isn't an empty list: who ended before stays out.
      removedTeammates = ['rtf_bob']
      await register()
      removedTeammates = undefined
      await register()
      await expect(acceptPhone()).rejects.toThrow('phone_removed')
    })

    it('changes nothing for a teammate’s computer: no pass, no check, no time limit', async () => {
      const verify = vi.spyOn(access.teammates, 'check')
      const computer = await accept({})
      const desk = await computer.reach()
      await later(150 * MINUTE_MS)
      expect(await desk.status()).toBe('ok')
      expect(connected()).toEqual([computer.deviceId])
      expect(verify).not.toHaveBeenCalled()
      expect(auth.fetches).toEqual([])
      expect(shared().get(computer.deviceId)).not.toHaveProperty('accountPhone')
    })

    it('never counts as the owner’s own phone, even on a share that names the owner', async () => {
      const { reach } = await accept({
        phone: true,
        shareId: 'share-ada',
        conversation: { source: 'orca', externalId: 'share-ada' },
        accountId: 'ada',
        phonePass: pass()
      })
      const mine = await reach()
      expect(await mine.renew(pass())).toEqual({ v: 1, state: 'ok' })
      expect(await mine.status()).toBe('ok')
      await later(1_000)
      expect(email.asked).toEqual([])
      // So the same sign-in's real opening of this computer is still told of.
      await (await openPhone()).status()
      await io(() => email.asked.length > 0)
      expect(email.asked).toEqual(['rtf_phone'])
    })

    it.each<[string, (ids: string[]) => unknown, boolean]>([
      ['unreadable_entry', (ids) => [7, '', ...ids], true],
      ['too_long', (ids) => [...Array.from({ length: 200 }, (_, n) => `rtf_${n}`), ...ids], true],
      ['not_a_list', (ids) => ({ ids }), false]
    ])(
      'is cut off by a broken list if that names it, else ends with its pass: %s',
      async (kind, broken, named) => {
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const own = await openPhone()
        expect(await own.status()).toBe('ok')
        await acceptPhone({ sid: 'rtf_before' })
        removedTeammates = ['rtf_before']
        await register()
        const ended = await acceptPhone()
        await ended.reach()
        const other = await acceptPhone({ sid: 'rtf_second' })
        await other.reach()

        // The owner's own removal in the same answer still counts.
        removed = ['rtf_phone']
        removedTeammates = broken(['rtf_bob'])
        await register()
        await register()
        await io(() => shared().list().length === (named ? 1 : 2))
        expect(rows().filter(({ accountPhone }) => accountPhone)).toEqual([])
        expect(signInsLeft()).toEqual(named ? ['rtf_second'] : ['rtf_bob', 'rtf_second'])
        expect(connected()).toContain(other.deviceId)
        // One known before stays out.
        await expect(acceptPhone({ sid: 'rtf_before' })).rejects.toThrow('phone_removed')
        const lines = warned.mock.calls.map((line) => line.join(' '))
        const told = lines.filter((line) => line.includes('broken list'))
        expect(told).toEqual([expect.stringMatching(new RegExp(`: ${kind}$`))])
        // Unnamed, it ends with its pass.
        await later(145 * MINUTE_MS)
        expect(connected()).not.toContain(ended.deviceId)
      }
    )

    it('stays when a full list, or this computer signing out, takes the owner’s own phones off', async () => {
      await openPhone()
      const { reach } = await acceptPhone()
      const mine = await reach()
      removed = Array.from({ length: 200 }, (_, index) => `rtf_${index}`)
      await register()
      expect(rows().filter(({ accountPhone }) => accountPhone)).toEqual([])
      linked = null
      signIn({})
      await later(1)
      expect(signInsLeft()).toEqual(['rtf_bob'])
      expect(await mine.status()).toBe('ok')
    })

    it('never mixes with the owner’s own phone, even under one sign-in', async () => {
      const own = await openPhone()
      const { reach } = await acceptPhone({ sid: 'rtf_phone' })
      const mine = await reach()
      expect(await own.call('repo.list')).not.toBe('forbidden')
      expect(await mine.call('repo.list')).toBe('forbidden')
      // Each accepts only its own account's pass, and one's newer pass gives the other no time.
      expect(await mine.renew(pass())).toMatchObject({ reason: 'not_this_account' })
      expect(await own.renew(bobs({ sid: 'rtf_phone' }))).toMatchObject({
        reason: 'not_this_account'
      })
      await later(100 * MINUTE_MS)
      await mine.renew(bobs({ sid: 'rtf_phone' }))
      await later(45 * MINUTE_MS)
      expect(await mine.status()).toBe('ok')
      expect(await (await connect(code)).call('status.get')).toBe('phone_pass_required')
      // Taking the owner's phones off leaves the teammate's.
      server.forgetAccountPhones(null)
      expect(rows().filter(({ accountPhone }) => accountPhone)).toEqual([])
      expect(await mine.status()).toBe('ok')
      expect(signInsLeft()).toEqual(['rtf_phone'])
    })

    it('keeps one record when it signs in again, and brings no other phone in', async () => {
      const key = nacl.sign.keyPair()
      const first = await acceptPhone({}, key)
      const again = await acceptPhone({ sid: 'rtf_newer' }, key)
      expect(again.deviceId).toBe(first.deviceId)
      expect(signInsLeft()).toEqual(['rtf_newer'])
      await expect(
        server.provisionBotSharePhone(first.deviceId, {
          devicePublicKey: b64(nacl.sign.keyPair().publicKey),
          sealKey: b64(phone.publicKey),
          credentialHash: 'h'.repeat(43)
        })
      ).rejects.toThrow('share_phone_refused')
    })

    it('stays out when its record is damaged', async () => {
      const { deviceId } = await acceptPhone()
      const file = join(root, 'bot-share-devices.json')
      const saved = JSON.parse(readFileSync(file, 'utf-8'))
      writeFileSync(
        file,
        JSON.stringify({ ...saved, devices: [{ ...saved.devices[0], accountPhone: 7 }] })
      )
      const damaged = new BotShareDeviceStore(root, () => true).get(deviceId)!
      expect(damaged.accountPhone).toEqual({ accountId: '', sessionId: '', phoneKey: '' })
      expect(server['teammateDevices'].phones.refuses(damaged.accountPhone, 'status.get')).toBe(
        true
      )
      expect(await access.teammates.check(damaged.accountPhone!, bobs())).toBe('not_this_account')
    })
  })
})
