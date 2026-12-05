// Switching cloud accounts in place on one profile keeps each account's received shares, keys and
// declined rows intact while isolating views, registry lookups, live connections and removals.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import {
  bindPairedTeammateView,
  clearPairedTeammateViews
} from '../../../shared/remote-runtime/pairing/paired-teammate-views'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../shared/workspace/identity/teammate-view-owner-name'
import * as requestConnections from '../../ipc/runtime-environments/connections/runtime-environment-request-connections'
import * as transportRetirement from '../../ipc/runtime-environments/connections/runtime-environment-transport-retirement'
import { SharedBotHosts } from './shared-bot-hosts'
import {
  newSharedBotHostEntry,
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore
} from './shared-bot-host-store'
import { keptSharedHostRegistry } from './shared-bot-host-key'
import type { MineShare } from './shared-bot-pairing'
import type { SharedBotsCloud } from './shared-bots-cloud'

const dirs: string[] = []
afterEach(() => {
  clearPairedTeammateViews()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

type MineAnswer = Awaited<ReturnType<SharedBotsCloud['mine']>>
const SIGNED_OUT: MineAnswer = { ok: false, status: 401, error: 'signed_out', retryAfterMs: null }

function makeShare(shareId: string, overrides: Partial<MineShare> = {}): MineShare {
  return {
    shareId,
    botId: `bot-${shareId}`,
    botName: `Agent ${shareId}`,
    ownerName: 'Owner',
    hostOnline: false,
    state: 'ready',
    held: [],
    ...overrides
  }
}

function readDisk(dir: string): {
  v: number
  shares: { shareId: string; accountId?: string; environmentId: string; deviceKey: unknown }[]
  declined: { shareId: string; accountId?: string; declinedAt: number }[]
} {
  return JSON.parse(readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8'))
}

describe('received shares across in-place cloud account switches', () => {
  it('keeps A’s rows, keys and declined shares across A -> B -> A, closes A’s connections, and isolates B', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-switch-'))
    dirs.push(dir)
    const closedConnections: string[] = []
    vi.spyOn(requestConnections, 'closeRemoteRuntimeRequestConnection').mockImplementation(
      (environmentId) => {
        closedConnections.push(environmentId)
      }
    )

    let account: string | null = 'acct-a'
    const shareA = makeShare('share-a')
    const shareADeclined = makeShare('share-a-declined', { state: 'needs-accept' })
    const shareB = makeShare('share-b')
    const byAccount: Record<string, MineShare[]> = {
      'acct-a': [shareA, shareADeclined],
      'acct-b': [shareB]
    }
    const cloud: SharedBotsCloud = {
      mine: async () =>
        account ? { ok: true, value: { v: 1, shares: byAccount[account] ?? [] } } : SIGNED_OUT,
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }

    const service = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })
    let removedEvents = 0
    service.store.onRemoved(() => {
      removedEvents += 1
    })
    const registry = keptSharedHostRegistry(
      service.store,
      () => service.listed(),
      () => service.ready()
    )

    try {
      // Account A loads its share and declines another; seed a valid offer so registry.host resolves under A.
      await service.refresh()
      expect(await service.decline('share-a-declined')).toBe(true)
      const entryA = service.store.get('share-a')!
      const offerA = {
        v: 1 as const,
        relay: {
          v: 1 as const,
          directorUrl: 'https://director.example.com',
          cellUrl: 'https://cell.example.com',
          assignmentEpoch: 1,
          relayHostId: 'AAAAAAAAAAAAAAAA',
          inviteToken: 'A'.repeat(43),
          e2eeFraming: 2 as const,
          inviteExpiresAt: 10_000
        },
        hostPublicKeyB64: Buffer.from(
          NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair().publicKey
        ).toString('base64'),
        deviceId: 'device-a',
        botId: entryA.botId
      }
      service.store.put({ ...entryA, offer: offerA })
      expect(entryA.accountId).toBe('acct-a')
      expect(registry.host(entryA.environmentId)).not.toBeNull()
      expect(service.views().map((view) => view.shareId)).toEqual(['share-a'])

      // Open teammate views: one on A's shared host, one on a paired server, and one on an unrelated bot.
      const sharedViewKey = personWorkspaceKey({
        folderWorkspaceId: 'folder:home-a',
        botId: entryA.botId,
        accountId: OWNER_VIEW_ACCOUNT
      })
      const sharedViewId = teammateViewOwner(sharedViewKey)
      const pairedViewKey = personWorkspaceKey({
        folderWorkspaceId: 'folder:home-paired',
        botId: 'bot-paired',
        accountId: OWNER_VIEW_ACCOUNT
      })
      const pairedViewId = teammateViewOwner(pairedViewKey)
      bindPairedTeammateView(pairedViewKey, 'paired-env-1')
      const otherSharedViewId = teammateViewOwner(
        personWorkspaceKey({
          folderWorkspaceId: 'folder:home-other',
          botId: 'bot-unrelated',
          accountId: OWNER_VIEW_ACCOUNT
        })
      )
      vi.spyOn(transportRetirement, 'listRuntimeEnvironmentTransportIds').mockReturnValue(
        new Set([entryA.environmentId, sharedViewId, pairedViewId, otherSharedViewId])
      )

      // Switch in place A -> B: A's base and shared teammate-view connections close, paired/other views stay.
      closedConnections.length = 0
      account = 'acct-b'
      await service.refresh()
      await service.flushed()

      expect(closedConnections).toContain(entryA.environmentId)
      expect(closedConnections).toContain(sharedViewId)
      expect(closedConnections).not.toContain(pairedViewId)
      expect(closedConnections).not.toContain(otherSharedViewId)
      expect(removedEvents).toBe(0)
      expect(service.store.wasRemoved(entryA.environmentId)).toBe(false)
      expect(service.views().map((view) => view.shareId)).toEqual(['share-b'])
      expect(service.store.list().map((entry) => entry.shareId)).toEqual(['share-b'])
      expect(service.store.get('share-a')).toBeUndefined()
      expect(registry.host(entryA.environmentId)).toBeNull()
      // Both A's and B's environment ids remain kept so A's sessions/port forwards are not retired.
      expect(registry.keptEnvironmentIds()).toEqual(
        expect.arrayContaining([entryA.environmentId, 'shared-bot-share-b'])
      )

      const entryB = service.store.get('share-b')!
      expect(entryB.accountId).toBe('acct-b')

      // Even an empty share list for B never removes A's rows, while B's own gone share IS removed.
      byAccount['acct-b'] = []
      await service.refresh()
      await service.flushed()

      expect(removedEvents).toBe(1)
      expect(service.store.wasRemoved(entryB.environmentId)).toBe(true)
      expect(service.store.wasRemoved(entryA.environmentId)).toBe(false)
      expect(service.views()).toEqual([])
      expect(registry.keptEnvironmentIds()).toEqual([entryA.environmentId])
      expect(readDisk(dir).shares.map((row) => [row.accountId, row.shareId])).toEqual([
        ['acct-a', 'share-a']
      ])

      // Switch back B -> A: A's original keys, environment id and declined state are intact.
      account = 'acct-a'
      await service.refresh()
      await service.flushed()

      const restoredA = service.store.get('share-a')!
      expect(restoredA.environmentId).toBe(entryA.environmentId)
      expect(restoredA.deviceKey).toEqual(entryA.deviceKey)
      expect(restoredA.sealKey).toEqual(entryA.sealKey)
      expect(registry.host(entryA.environmentId)).not.toBeNull()
      expect(service.views().map((view) => view.shareId)).toEqual(['share-a'])
      expect(service.state().requests).toEqual([])
    } finally {
      service.stop()
      await service.flushed()
    }
  })

  it('keeps sign-out destructive for the signing-out account without touching another account’s rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-signout-scoped-'))
    dirs.push(dir)
    let account: string | null = 'acct-a'
    const byAccount: Record<string, MineShare[]> = {
      'acct-a': [makeShare('share-a')],
      'acct-b': [makeShare('share-b')]
    }
    const cloud: SharedBotsCloud = {
      mine: async () =>
        account ? { ok: true, value: { v: 1, shares: byAccount[account] ?? [] } } : SIGNED_OUT,
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }
    const service = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })

    try {
      await service.refresh()
      const keyA = service.store.get('share-a')!.deviceKey

      account = 'acct-b'
      await service.refresh()
      const envB = service.store.get('share-b')!.environmentId

      // Account B signs out: B's rows go as before, while A's remain on disk.
      account = null
      await service.refresh()
      await service.flushed()

      expect(service.store.list()).toEqual([])
      expect(service.store.wasRemoved(envB)).toBe(true)
      expect(readDisk(dir).shares.map((row) => [row.accountId, row.shareId])).toEqual([
        ['acct-a', 'share-a']
      ])

      // Signing back into A finds A's keys untouched.
      account = 'acct-a'
      await service.refresh()
      expect(service.store.get('share-a')?.deviceKey).toEqual(keyA)
    } finally {
      service.stop()
      await service.flushed()
    }
  })

  it('removes A’s rows even when B signs in before A’s sign-out read lands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-signout-race-'))
    dirs.push(dir)
    let account: string | null = 'acct-a'
    let releaseFirstRead: () => void = () => {}
    let mineCalls = 0
    const cloud: SharedBotsCloud = {
      mine: async () => {
        mineCalls += 1
        if (mineCalls === 2) {
          await new Promise<void>((resolve) => {
            releaseFirstRead = resolve
          })
          return { ok: true, value: { v: 1, shares: [makeShare('share-a')] } }
        }
        if (account === 'acct-a') {
          return { ok: true, value: { v: 1, shares: [makeShare('share-a')] } }
        }
        if (account === 'acct-b') {
          return { ok: true, value: { v: 1, shares: [makeShare('share-b')] } }
        }
        return SIGNED_OUT
      },
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }
    const service = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })

    try {
      await service.refresh()
      const envA = service.store.get('share-a')!.environmentId

      // Hold a read in flight for A, sign out of A, and immediately sign in as B before it lands.
      const inFlight = service.refresh()
      await vi.waitFor(() => expect(mineCalls).toBe(2))
      account = null
      void service.refresh()
      account = 'acct-b'
      const afterSignIn = service.refresh()
      releaseFirstRead()
      await Promise.all([inFlight, afterSignIn])
      await service.flushed()

      expect(service.store.wasRemoved(envA)).toBe(true)
      expect(service.views().map((view) => view.shareId)).toEqual(['share-b'])
      expect(readDisk(dir).shares.map((row) => [row.accountId, row.shareId])).toEqual([
        ['acct-b', 'share-b']
      ])
    } finally {
      service.stop()
      await service.flushed()
    }
  })

  it('keeps A’s rows and keys when A signs out and back in before an in-flight read lands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-signout-return-'))
    dirs.push(dir)
    let account: string | null = 'acct-a'
    let releaseInFlight: () => void = () => {}
    let mineCalls = 0
    const cloud: SharedBotsCloud = {
      mine: async () => {
        mineCalls += 1
        if (mineCalls === 2) {
          await new Promise<void>((resolve) => {
            releaseInFlight = resolve
          })
          // Return a stale empty list so applying it (or running the stale sign-out) would recreate keys.
          return { ok: true, value: { v: 1, shares: [] } }
        }
        return account ? { ok: true, value: { v: 1, shares: [makeShare('share-a')] } } : SIGNED_OUT
      },
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }
    const service = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })

    try {
      await service.refresh()
      const keyA = service.store.get('share-a')!.deviceKey

      const inFlight = service.refresh()
      await vi.waitFor(() => expect(mineCalls).toBe(2))
      account = null
      void service.refresh()
      account = 'acct-a'
      const afterReturn = service.refresh()
      releaseInFlight()
      await Promise.all([inFlight, afterReturn])
      await service.flushed()

      expect(service.store.get('share-a')?.deviceKey).toEqual(keyA)
      expect(service.views().map((view) => view.shareId)).toEqual(['share-a'])
    } finally {
      service.stop()
      await service.flushed()
    }
  })

  it('removes ownerless unread rows on an empty list or sign-out without touching another account’s unread rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-unread-ownerless-'))
    dirs.push(dir)
    const ownerless = { shareId: 'share-unread-legacy', bad: 1 }
    const otherAccount = { shareId: 'share-unread-b', accountId: 'acct-b', bad: 1 }
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: [ownerless, otherAccount], declined: [] })
    )

    let account: string | null = 'acct-a'
    const cloud: SharedBotsCloud = {
      mine: async () => (account ? { ok: true, value: { v: 1, shares: [] } } : SIGNED_OUT),
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }
    const service = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })

    try {
      await service.refresh()
      await service.flushed()
      expect(service.store.hasUnread('share-unread-legacy')).toBe(false)
      expect(readDisk(dir).shares).toEqual([otherAccount])

      // Sign-out also clears an ownerless unread row on disk while keeping B's unread row.
      const signOutDir = mkdtempSync(join(tmpdir(), 'shared-bot-unread-signout-'))
      dirs.push(signOutDir)
      writeFileSync(
        join(signOutDir, SHARED_BOT_HOSTS_FILENAME),
        JSON.stringify({ v: 1, shares: [ownerless, otherAccount], declined: [] })
      )
      let signOutAccount: string | null = 'acct-a'
      const signOutService = new SharedBotHosts({
        userDataPath: signOutDir,
        account: () => signOutAccount,
        cloud: () => ({
          ...cloud,
          mine: async () =>
            signOutAccount ? { ok: true, value: { v: 1, shares: [] } } : SIGNED_OUT
        }),
        publish: () => {},
        now: () => 1_000
      })
      signOutAccount = null
      await signOutService.refresh()
      signOutService.stop()
      await signOutService.flushed()
      expect(readDisk(signOutDir).shares).toEqual([otherAccount])
    } finally {
      service.stop()
      await service.flushed()
    }
  })

  it('keeps an ownerless unread row claimed by A when B refreshes empty, and removes it when A’s list drops it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-unread-switch-'))
    dirs.push(dir)
    const ownerless = { shareId: 'share-unread-a', bad: 1 }
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: [ownerless], declined: [] })
    )

    let account: string | null = 'acct-a'
    const byAccount: Record<string, MineShare[]> = {
      'acct-a': [makeShare('share-unread-a')],
      'acct-b': []
    }
    const cloud: SharedBotsCloud = {
      mine: async () =>
        account ? { ok: true, value: { v: 1, shares: byAccount[account] ?? [] } } : SIGNED_OUT,
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }
    const service = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })

    try {
      // Account A lists share-unread-a: the legacy unreadable row stays untouched on disk.
      await service.refresh()
      await service.flushed()
      expect(readDisk(dir).shares).toEqual([ownerless])

      // Switch to B with an empty list: B must not delete A's claimed ownerless unreadable row.
      account = 'acct-b'
      await service.refresh()
      await service.flushed()
      expect(readDisk(dir).shares).toEqual([ownerless])

      // Switch back to A and drop it from A's list: A removes it cleanly.
      account = 'acct-a'
      byAccount['acct-a'] = []
      await service.refresh()
      await service.flushed()
      expect(readDisk(dir).shares).toEqual([])
    } finally {
      service.stop()
      await service.flushed()
    }
  })

  it('persists claimed ownerless unread ownership across a restart as B until A drops it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-unread-restart-'))
    dirs.push(dir)
    const ownerless = { shareId: 'share-unread-a', bad: 1 }
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: [ownerless], declined: [] })
    )

    let account: string | null = 'acct-a'
    const byAccount: Record<string, MineShare[]> = {
      'acct-a': [makeShare('share-unread-a')],
      'acct-b': []
    }
    const cloud: SharedBotsCloud = {
      mine: async () =>
        account ? { ok: true, value: { v: 1, shares: byAccount[account] ?? [] } } : SIGNED_OUT,
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }

    // Launch 1: A claims the legacy unread row, switches to B, and quits.
    const first = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })
    await first.refresh()
    account = 'acct-b'
    await first.refresh()
    first.stop()
    await first.flushed()

    // Launch 2 (restart as B): persisted ownership keeps B's empty list from deleting A's row.
    const second = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => cloud,
      publish: () => {},
      now: () => 2_000
    })
    try {
      await second.refresh()
      await second.flushed()
      expect(readDisk(dir).shares).toEqual([ownerless])

      // Switch back to A and drop it from A's list: A still removes it cleanly, pruning unreadOwners.
      account = 'acct-a'
      byAccount['acct-a'] = []
      await second.refresh()
      await second.flushed()
      expect(readDisk(dir)).toEqual({ v: 1, shares: [], declined: [] })
    } finally {
      second.stop()
      await second.flushed()
    }
  })
})

describe('old-format shared-bot-hosts.json migration', () => {
  it('claims legacy rows in memory only in read-only mode without writing to disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-readonly-'))
    dirs.push(dir)
    const legacy = newSharedBotHostEntry({
      shareId: 'share-legacy',
      botId: 'bot-legacy',
      botName: 'Legacy',
      ownerName: 'Owner'
    })
    const rawText = JSON.stringify({ v: 1, shares: [legacy], declined: [] })
    writeFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), rawText)

    let account: string | null = null
    const store = new SharedBotHostStore(dir, {
      account: () => account,
      readOnly: true
    })
    await store.load()
    expect(store.list()).toEqual([])

    account = 'acct-a'
    expect(store.list().map((entry) => [entry.accountId, entry.shareId])).toEqual([
      ['acct-a', 'share-legacy']
    ])
    await store.flushed()
    expect(readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')).toBe(rawText)

    // Explicit saves (e.g. relay.save updating refusedInvite/resume) still persist and read back.
    store.put({ ...store.get('share-legacy')!, refusedInvite: 'spent-invite' })
    expect(store.get('share-legacy')?.refusedInvite).toBe('spent-invite')
    await store.flushed()
  })
  it('assigns legacy rows without accountId to the signed-in account on first load', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-migrate-signed-in-'))
    dirs.push(dir)
    const legacy = newSharedBotHostEntry({
      shareId: 'share-legacy',
      botId: 'bot-legacy',
      botName: 'Legacy',
      ownerName: 'Owner'
    })
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({
        v: 1,
        shares: [legacy],
        declined: [{ shareId: 'share-declined-legacy', declinedAt: 42 }]
      })
    )

    let account: string | null = 'acct-a'
    const store = new SharedBotHostStore(dir, { account: () => account })
    await store.load()
    await store.flushed()

    expect(store.get('share-legacy')?.accountId).toBe('acct-a')
    expect(store.get('share-legacy')?.deviceKey).toEqual(legacy.deviceKey)
    expect(store.answer('share-declined-legacy')).toEqual({ declinedAt: 42 })

    const disk = readDisk(dir)
    expect(disk.shares).toEqual([
      expect.objectContaining({ shareId: 'share-legacy', accountId: 'acct-a' })
    ])
    expect(disk.declined).toEqual([
      { shareId: 'share-declined-legacy', accountId: 'acct-a', declinedAt: 42 }
    ])

    // Account B does not see A's migrated rows or declined rows.
    account = 'acct-b'
    expect(store.list()).toEqual([])
    expect(store.answer('share-declined-legacy')).toEqual({})
  })

  it('leaves legacy rows unassigned while signed out and assigns them on the next sign-in', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-migrate-signed-out-'))
    dirs.push(dir)
    const legacy = newSharedBotHostEntry({
      shareId: 'share-legacy',
      botId: 'bot-legacy',
      botName: 'Legacy',
      ownerName: 'Owner'
    })
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({
        v: 1,
        shares: [legacy],
        declined: [{ shareId: 'share-declined-legacy', declinedAt: 99 }]
      })
    )

    let account: string | null = null
    const cloud: SharedBotsCloud = {
      mine: async () =>
        account ? { ok: true, value: { v: 1, shares: [makeShare('share-legacy')] } } : SIGNED_OUT,
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }
    const service = new SharedBotHosts({
      userDataPath: dir,
      account: () => account,
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })

    try {
      // Loaded and refreshed while nobody is signed in: rows remain unassigned and are not deleted.
      await service.refresh()
      await service.flushed()
      expect(service.store.list()).toEqual([])
      expect(readDisk(dir).shares).toEqual([
        expect.objectContaining({ shareId: 'share-legacy', deviceKey: legacy.deviceKey })
      ])
      expect(readDisk(dir).shares[0]?.accountId).toBeUndefined()
      expect(readDisk(dir).declined[0]?.accountId).toBeUndefined()

      // Next sign-in claims the unassigned rows without losing their keys.
      account = 'acct-b'
      await service.refresh()
      await service.flushed()
      expect(service.store.get('share-legacy')?.accountId).toBe('acct-b')
      expect(service.store.get('share-legacy')?.deviceKey).toEqual(legacy.deviceKey)
      expect(service.store.answer('share-declined-legacy')).toEqual({ declinedAt: 99 })
      expect(readDisk(dir).shares[0]?.accountId).toBe('acct-b')
      expect(readDisk(dir).declined[0]?.accountId).toBe('acct-b')
    } finally {
      service.stop()
      await service.flushed()
    }
  })
})
