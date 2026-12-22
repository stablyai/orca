// A phone that a computer opened by sign-in, over real encrypted connections and real signatures: how
// long it stays connected, beside one paired by QR code. Orca Cloud is a stand-in.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as realDelay } from 'node:timers/promises'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { openComputerCode } from '../../shared/bots/bot-team-share-seal'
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
import type { InviteWakeEvent } from '../connector-cloud/connector-invite-wake'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { RelayRevokeOutbox } from '../runtime/mobile-cloud-relay/pairing/relay-revoke-outbox'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { normalizeLoadedDeviceRow } from '../runtime/rpc/server/pairing/device-registry-row-validation'
import { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { PhoneAccountAccess } from './phone-account-access'
import { PhonePassVerifier } from './phone-pass-verifier'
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
let asks: PendingComputerOpen[]
let removed: string[]
let answers: ComputerOpenAnswer[]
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
  server.setMobileRelayPairingProvider({
    createPairingRelay: async (relayDeviceId) => {
      const inviteExpiresAt = Date.now() + 5 * MINUTE_MS
      return {
        relay: {
          v: 1,
          directorUrl: 'https://director.example.com',
          cellUrl: 'https://cell.example.com',
          assignmentEpoch: 1,
          relayHostId: 'relayHostId00001',
          inviteToken: 'A'.repeat(43),
          e2eeFraming: 2,
          inviteExpiresAt
        },
        binding: {
          relayHostId: 'relayHostId00001',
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
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    now: NOW
  })
  resetAuth()
  asks = []
  removed = []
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
          removedSessionIds: removed
        }
        return { ok: true, value: schema.parse(value) }
      }
    }
  }
  access = new PhoneAccountAccess({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: it only calls what the stand-in has.
    cloud: cloud as unknown as ConstructorParameters<typeof PhoneAccountAccess>[0]['cloud'],
    kind: 'desktop',
    computer: () => ({
      name: 'Studio Mac',
      platform: 'darwin',
      publicKey: server.getE2EEPublicKey() ?? ''
    }),
    onComputerReady: () => () => {},
    passes: new PhonePassVerifier({ origin: AUTH, fetchImpl: authFetch }),
    mintCode: (name, proved) => server.createAccountPhoneOffer(name, proved),
    discardCode: (deviceId) => server.discardPendingMobilePairingDevice(deviceId),
    endPhones: (sessionIds) => server.endAccountPhones(sessionIds)
  })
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
  const openPhone = async () => {
    signIn()
    access.start()
    asks = [
      {
        requestId: 'open-1',
        accountId: 'ada',
        sessionId: 'rtf_phone',
        sealKey: b64(phone.publicKey),
        phonePass: pass(),
        expiresAt: Date.now() + 2 * MINUTE_MS
      }
    ]
    await register()
    const url = openComputerCode(NODE_PAIRED_E2EE_PRIMITIVES, {
      sealSecretKey: phone.secretKey,
      sealed: answers[0].state === 'opened' ? answers[0].sealedCode : '',
      requestId: 'open-1'
    })
    code = decodePairingOffer(url!)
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
})
