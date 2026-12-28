// A server keeps the shares its account accepted elsewhere, with keys of its own: never one nobody
// accepted, never another account's, and none once signed out.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConnectorShareAcceptRequest } from '#shared/connector-share-contract'
import { sealBotTeamShareOffer } from '#shared/bots/sharing/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import {
  listSharedHostEnvironments,
  setSharedHosts,
  sharedHostsReady
} from '#shared/remote-runtime/pairing/shared-host-keys'
import { createOrcadPairedEnvironmentOptions } from '../../orcad/host-runtime/orcad-paired-environment-options'
import { initializeActiveTeamProfile } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { withTeamSharingOn } from '../team-share/team-sharing-switch.test-fixture'
import { keepServerSharedBotHosts } from './server-shared-bot-hosts'
import { SHARED_BOT_HOSTS_FILENAME } from './shared-bot-host-store'
import type { MineShare } from './shared-bot-pairing'

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const HOST_KEY = b64(NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair().publicKey)
const SIGNED_OUT = { ok: false, status: 401, error: 'signed_out', retryAfterMs: null } as const
const AWAY = { ok: false, status: 503, error: 'unavailable', retryAfterMs: null } as const

withTeamSharingOn()
const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  setSharedHosts(null)
})

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'server-shared-hosts-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const ivy = (state: MineShare['state']): MineShare => ({
  shareId: 'share-1',
  botId: 'bot-1',
  botName: 'Ivy',
  ownerName: 'Ada',
  hostOnline: false,
  state,
  held: []
})

/** Orca Cloud and the sharer, as one server's connector reaches them. */
function cloud(shares: Record<string, MineShare[]>, first: string | null = 'bea') {
  const world = { account: first, reachable: true, accepts: 0, shares }
  let switched = (_account: string | null): void => {}
  const mine = () => world.shares[world.account ?? ''] ?? []
  const connector = {
    signedInAccount: () => world.account,
    origin: () => 'https://cloud.example',
    invites: { up: true, listen: () => () => true, releaseShares: () => {} },
    onAccountSwitched: (listener: typeof switched) => {
      switched = listener
      return () => {}
    },
    readShares: async () =>
      world.account === null
        ? SIGNED_OUT
        : world.reachable
          ? { ok: true, value: { v: 1, shares: structuredClone(mine()) } }
          : AWAY,
    call: async (path: string, request: ConnectorShareAcceptRequest) => {
      world.accepts++
      const share = mine().find((entry) => path.includes(entry.shareId))!
      const relay = {
        v: 1 as const,
        directorUrl: 'https://director.example',
        cellUrl: 'https://cell.example',
        assignmentEpoch: 1,
        relayHostId: 'AbCdEf0123_-xyZ9',
        inviteToken: 'i'.repeat(43),
        e2eeFraming: 2 as const,
        // Spent already: the offer is kept, and no relay is dialed.
        inviteExpiresAt: 1
      }
      const offer = {
        v: 1 as const,
        botId: share.botId,
        deviceId: 'device-2',
        hostPublicKeyB64: HOST_KEY,
        relay
      }
      share.offers = [
        ...(share.offers ?? []),
        {
          devicePublicKey: request.devicePublicKey,
          sealedOffer: sealBotTeamShareOffer(NODE_PAIRED_E2EE_PRIMITIVES, {
            sealKey: request.sealKey,
            offer
          })
        }
      ]
      return { ok: true, value: { status: 'queued' } }
    }
  }
  return {
    world,
    connector,
    signIn: (account: string | null) => {
      world.account = account
      switched(account)
    }
  }
}

type Runtime = Parameters<ReturnType<typeof keepServerSharedBotHosts>['start']>[0]

/** Who the profile the server opens is signed in as, known before its connector runs. */
function openProfile(dir: string, userId: string | null): void {
  initializeActiveTeamProfile(dir, {
    id: 'local-default',
    name: 'Personal',
    avatar: { kind: 'initials', initials: 'P', color: 'neutral' },
    kind: userId ? 'cloud-linked' : 'local',
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: 1,
    ...(userId
      ? { cloud: { cloudProfileId: 'cp', userId, email: 'x@example.test', linkedAt: 1 } }
      : {})
  })
}

function serve(
  dir: string,
  { connector, world }: ReturnType<typeof cloud>,
  opened = world.account
) {
  openProfile(dir, opened)
  const server = keepServerSharedBotHosts(dir, { getBots: () => [] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a server's shares use only these members of the runtime.
  const runtime = {
    getConnectorCloud: () => connector,
    parts: { host: { botShareDevices: null } },
    onBotShareHostKeyReady: () => () => {}
  } as unknown as Runtime
  server.start(runtime, () => false)
  cleanups.push(() => server.hosts.stop())
  return server.hosts
}

const listed = () => listSharedHostEnvironments().map((environment) => environment.name)
const saved = (dir: string): string => readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')

/** The first read asks for this server's own offer; the next one opens it. */
async function paired(hosts: ReturnType<typeof serve>): Promise<void> {
  await hosts.refresh()
  await hosts.refresh()
  await hosts.flushed()
}

describe("a server's shared agents", () => {
  it('takes up a share accepted elsewhere, and keeps its keys over a restart offline', async () => {
    const dir = folder()
    const bea = cloud({ bea: [ivy('ready')] })
    const hosts = serve(dir, bea)
    await paired(hosts)
    expect(listed()).toEqual(['Ivy'])
    hosts.stop()
    const before = saved(dir)

    bea.world.reachable = false
    const restarted = serve(dir, bea)
    await sharedHostsReady()
    await restarted.refresh()
    expect(listed()).toEqual(['Ivy'])
    await restarted.flushed()
    expect(saved(dir)).toBe(before)
  })

  it('never accepts a share nobody accepted', async () => {
    const dir = folder()
    const bea = cloud({ bea: [ivy('needs-accept')] })
    await paired(serve(dir, bea))
    expect(bea.world.accepts).toBe(0)
    expect(listed()).toEqual([])
    expect(existsSync(join(dir, SHARED_BOT_HOSTS_FILENAME))).toBe(false)
  })

  it('drops a share that was declined or ended, with its keys', async () => {
    const dir = folder()
    const bea = cloud({ bea: [ivy('ready')] })
    const hosts = serve(dir, bea)
    await paired(hosts)
    bea.world.shares.bea = []
    await hosts.refresh()
    await hosts.flushed()
    expect(listed()).toEqual([])
    expect(saved(dir)).not.toContain('secretKeyB64')
  })

  it.each([null, 'cy'])('drops them when the account becomes %s, cloud or not', async (next) => {
    const dir = folder()
    const bea = cloud({ bea: [ivy('ready')] })
    const hosts = serve(dir, bea)
    await paired(hosts)
    bea.world.reachable = false
    bea.signIn(next)
    await Promise.resolve()
    expect(listed()).toEqual([])
    await hosts.flushed()
    expect(saved(dir)).not.toContain('secretKeyB64')
  })

  it.each([null, 'cy'])(
    'shows none after the account became %s while it was stopped',
    async (next) => {
      const dir = folder()
      const first = serve(dir, cloud({ bea: [ivy('ready')] }))
      await paired(first)
      first.stop()
      const later = cloud({}, next)
      later.world.reachable = false
      const hosts = serve(dir, later)
      await sharedHostsReady()
      expect(listed()).toEqual([])
      await hosts.flushed()
      expect(saved(dir)).not.toContain('secretKeyB64')
    }
  )

  it('shows none after the account became cy between opening the profile and connecting', async () => {
    const dir = folder()
    const first = serve(dir, cloud({ bea: [ivy('ready')] }))
    await paired(first)
    first.stop()
    const later = cloud({}, 'cy')
    later.world.reachable = false
    const hosts = serve(dir, later, 'bea')
    await hosts.refresh()
    expect(listed()).toEqual([])
    await hosts.flushed()
    expect(saved(dir)).not.toContain('secretKeyB64')
  })

  it("leaves the file to the window's process in the desktop's backend", async () => {
    expect(createOrcadPairedEnvironmentOptions(null).sharedHosts).toBeNull()
    await sharedHostsReady()
    expect(listed()).toEqual([])
  })
})
