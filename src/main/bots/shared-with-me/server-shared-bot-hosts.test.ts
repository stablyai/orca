// A server keeps the shares its account accepted elsewhere, with keys of its own: never one nobody
// accepted, never another account's, and none once signed out.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorShareAcceptRequest } from '#shared/connectors/connector-share-contract'
import { sealBotTeamShareOffer } from '#shared/bots/sharing/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import {
  listSharedHostEnvironments,
  setSharedHosts,
  sharedHostKey,
  sharedHostsReady
} from '#shared/remote-runtime/pairing/shared-host-keys'
import { initializeActiveTeamProfile } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { withTeamSharingOn } from '../team-share/team-sharing-switch.test-fixture'
import { keepServerSharedBotHosts } from './server-shared-bot-hosts'
import { SHARED_BOT_HOSTS_FILENAME } from './shared-bot-host-store'
import type { MineShare } from './shared-bot-pairing'

import { setAllWindowBroadcaster } from '../../host/full-window-broadcast-port'
import { registerSharedBotHostsHandlers } from '../../ipc/shared-bot-hosts'
import { setSharedHostsOwner } from './runtime-environment-shared-hosts'
import { remoteRuntimeSubscriptions as streams } from '../../runtime/environments/saved-runtime-environments'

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
  const switched = new Set<(account: string | null) => void>()
  let signingOut = false
  const mine = () => world.shares[world.account ?? ''] ?? []
  const connector = {
    origin: () => 'https://cloud.example',
    isSigningOut: () => signingOut,
    invites: { up: true, listen: () => () => true, releaseShares: () => {} },
    onAccountSwitched: (listener: (account: string | null) => void) => {
      switched.add(listener)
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
    /** The profile says the account first; the connector then tells its listeners. */
    signIn: (dir: string, account: string | null) => {
      world.account = account
      openProfile(dir, account)
      return () => switched.forEach((listener) => listener(account))
    },
    /** The connector leaves first; the profile names the account until the cloud heard of it. */
    startSignOut: () => {
      world.account = null
      signingOut = true
      switched.forEach((listener) => listener(null))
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

function serve(dir: string, bea: ReturnType<typeof cloud>, before?: Promise<void>) {
  openProfile(dir, bea.world.account)
  const { hosts, start } = keep(dir, bea)
  start(before)
  return hosts
}

/** The server before its connector runs, and that start. */
function keep(dir: string, { connector }: ReturnType<typeof cloud>) {
  const server = keepServerSharedBotHosts(dir, { getBots: () => [] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a server's shares use only these members of the runtime.
  const runtime = {
    parts: {
      host: { botShareDevices: null },
      bots: { getConnectorCloud: () => connector, onBotShareHostKeyReady: () => () => {} }
    }
  } as unknown as Runtime
  cleanups.push(() => server.hosts.stop())
  return {
    hosts: server.hosts,
    start: (before?: Promise<void>) => server.start(runtime, () => false, before)
  }
}

const VIEW = teammateViewOwner(
  personWorkspaceKey({ botId: 'bot-1', accountId: 'dee', folderWorkspaceId: 'folder-1' })
)
/** What any reader of the shared hosts gets: by list, by id, and through a view of a teammate. */
const listed = () => {
  const names = listSharedHostEnvironments().map((environment) => environment.name)
  const byId = ['shared-bot-share-1', VIEW].flatMap((id) => sharedHostKey(id)?.name ?? [])
  expect(byId).toEqual(names.flatMap((name) => [name, name]))
  return names
}
const saved = (dir: string): string => readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')

/** Bea's paired share as a build from before entries named their account left it. */
async function savedByOlderBuild(dir: string): Promise<string> {
  const hosts = serve(dir, cloud({ bea: [ivy('ready')] }))
  await paired(hosts)
  hosts.stop()
  const file: { shares: { account?: string; deviceKey: { secretKeyB64: string } }[] } = JSON.parse(
    saved(dir)
  )
  file.shares.forEach((share) => delete share.account)
  writeFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), JSON.stringify(file))
  return file.shares[0].deviceKey.secretKeyB64
}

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
    const tell = bea.signIn(dir, next)
    // At once, before anything is told or cleaned up.
    expect(listed()).toEqual([])
    tell()
    await hosts.ready()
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

  it('shows none when the account becomes cy before the connector runs', async () => {
    const dir = folder()
    const first = serve(dir, cloud({ bea: [ivy('ready')] }))
    await paired(first)
    first.stop()
    const later = cloud({ bea: [ivy('ready')] })
    later.world.reachable = false
    openProfile(dir, 'bea')
    const { hosts, start } = keep(dir, later)
    await sharedHostsReady()
    expect(listed()).toEqual(['Ivy'])
    later.signIn(dir, 'cy')
    expect(listed()).toEqual([])
    // The start waits for the network settings; readers do not.
    start(new Promise(() => {}))
    await sharedHostsReady()
    expect(listed()).toEqual([])
    await hosts.ready()
    await hosts.flushed()
    expect(saved(dir)).not.toContain('secretKeyB64')
  })

  it('drops a list answered while signing out, before the profile forgets the account', async () => {
    const dir = folder()
    const bea = cloud({ bea: [ivy('ready')] })
    const hosts = serve(dir, bea)
    await paired(hosts)
    const { readShares } = bea.connector
    let answerNow = (): void => {}
    bea.connector.readShares = async () => {
      const answer = await readShares()
      await new Promise<void>((resolve) => (answerNow = resolve))
      return answer
    }
    const late = hosts.refresh()
    await new Promise((resolve) => setImmediate(resolve))
    bea.connector.readShares = readShares
    bea.startSignOut()
    expect(listed()).toEqual([])
    answerNow()
    await late
    await hosts.refresh()
    expect(listed()).toEqual([])
    openProfile(dir, null)
    await hosts.flushed()
    expect(saved(dir)).not.toContain('secretKeyB64')
  })

  it("shows an older build's shares to nobody until the cloud lists them, then with their keys", async () => {
    const dir = folder()
    const key = await savedByOlderBuild(dir)
    const bea = cloud({ bea: [ivy('ready')] })
    bea.world.reachable = false
    const hosts = serve(dir, bea)
    await hosts.refresh()
    expect(listed()).toEqual([])
    bea.world.reachable = true
    await hosts.refresh()
    expect(listed()).toEqual(['Ivy'])
    await hosts.flushed()
    expect(saved(dir)).toContain(key)
  })

  it("never shows an older build's shares to another account, stopped or switched live", async () => {
    const dir = folder()
    const key = await savedByOlderBuild(dir)
    const cy = cloud({ cy: [] }, 'cy')
    cy.world.reachable = false
    const hosts = serve(dir, cy)
    await hosts.refresh()
    expect(listed()).toEqual([])
    cy.world.reachable = true
    await hosts.refresh()
    await hosts.flushed()
    expect(saved(dir)).not.toContain(key)
    hosts.stop()

    const again = await savedByOlderBuild(dir)
    const bea = cloud({})
    bea.world.reachable = false
    const live = serve(dir, bea)
    await live.refresh()
    bea.signIn(dir, 'cy')()
    await live.ready()
    await live.flushed()
    expect(listed()).toEqual([])
    expect(saved(dir)).not.toContain(again)
  })
})

function backend(dir: string, { connector, world }: ReturnType<typeof cloud>) {
  // Another file in this worker may have left its window broadcast behind.
  setAllWindowBroadcaster(null)
  const lifetime = new AbortController()
  const account = () => world.account
  const backendCloud = { ...connector, knownAccount: account, signedInAccount: account }
  const bots = {
    getConnectorCloud: () => backendCloud,
    onBotShareHostKeyReady: () => () => {},
    notifySharedBotsChanged: () => {}
  }
  cleanups.push(() => {
    lifetime.abort()
    setSharedHostsOwner(null)
  })
  type Options = Parameters<typeof registerSharedBotHostsHandlers>[0]
  return registerSharedBotHostsHandlers({
    userDataPath: dir,
    backendLifetime: lifetime.signal,
    registrar: { handle: () => {} },
    onFocus: () => {},
    isFenced: () => lifetime.signal.aborted,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the connector and host key are used.
    runtime: { parts: { bots, host: {} } } as unknown as Options['runtime'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no local agents or legacy homes.
    store: { getBots: () => [], getFolderWorkspaces: () => [] } as unknown as Options['store']
  })
}

describe('backend shared agents', () => {
  it('withdraws the old account’s list and signing keys even when offline', async () => {
    const dir = folder()
    const bea = cloud({ bea: [ivy('ready')] })
    const seed = serve(dir, bea)
    await paired(seed)
    seed.stop()
    bea.world.reachable = false
    const hosts = backend(dir, bea)
    await sharedHostsReady()
    expect(listed()).toEqual(['Ivy'])
    bea.signIn(dir, 'cy')()
    expect(listed()).toEqual([])
    await hosts.refresh()
    expect(listed()).toEqual([])
  })

  it('closes remote teammate streams on account change and sharing off', async () => {
    const dir = folder()
    const bea = cloud({})
    backend(dir, bea)
    await sharedHostsReady()
    const hold = () =>
      streams.set(VIEW, {
        requestId: VIEW,
        environmentId: VIEW,
        ownerWebContentsId: 1,
        setupController: new AbortController(),
        disposeRendererLifetime: () => {},
        notifyClosed: () => {},
        close: () => {},
        sendBinary: () => false
      })
    cleanups.push(() => streams.delete(VIEW))
    hold()
    bea.signIn(dir, 'cy')()
    expect.soft(streams.has(VIEW)).toBe(false)
    hold()
    vi.stubEnv('ORCA_TEST_TEAM_SHARING', '0')
    openProfile(dir, null)
    await Promise.resolve()
    vi.unstubAllEnvs()
    expect(streams.has(VIEW)).toBe(false)
  })
})
