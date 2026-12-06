// Pairing wins: when a shared agent's host is already paired on this computer, its share stays
// parked (not listed, no Relay dial, no invite card) until the pairing is removed.
import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SharedBotHostsState } from '../../../shared/bots/shared-bot-hosts'
import { sealBotTeamShareOffer } from '../../../shared/bots/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import {
  keptSharedHostEnvironmentIds,
  listSharedHostEnvironments,
  setSharedHosts,
  sharedHostEnvironment
} from '../../../shared/remote-runtime/pairing/shared-host-keys'
import type { RemoteRuntimeSharedConnectionDiagnostics } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import {
  clearRuntimeEnvironmentManualDisconnect,
  markRuntimeEnvironmentManuallyDisconnected
} from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { notifyRuntimeEnvironmentCatalogChanged } from '../../ipc/runtime-environments/catalog/runtime-environment-catalog-broadcast'
import { newSharedBotHostEntry, SharedBotHostStore } from './shared-bot-host-store'
import type { MineShare } from './shared-bot-pairing'

type DiagnosticsListener = (event: {
  environmentId: string
  diagnostics: RemoteRuntimeSharedConnectionDiagnostics
}) => void

const relayEdge = vi.hoisted(() => {
  const connected: string[] = []
  const closed: string[] = []
  const states = new Map<string, RemoteRuntimeSharedConnectionDiagnostics['state']>()
  const listeners = new Set<DiagnosticsListener>()
  let holdReconnect = false
  return {
    connected,
    closed,
    states,
    listeners,
    get holdReconnect() {
      return holdReconnect
    },
    set holdReconnect(value: boolean) {
      holdReconnect = value
    }
  }
})

const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
const publishedStates: SharedBotHostsState[] = []

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      ipcHandlers.set(channel, handler),
    removeHandler: (channel: string) => ipcHandlers.delete(channel)
  },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (channel: string, state: SharedBotHostsState) => {
            if (channel === 'sharedBotHosts:changed') {
              publishedStates.push(state)
            }
          }
        }
      }
    ]
  }
}))

function diagnosticsOf(
  state: RemoteRuntimeSharedConnectionDiagnostics['state']
): RemoteRuntimeSharedConnectionDiagnostics {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sharedBotHostLink reads only `diagnostics.state`.
  return { state } as RemoteRuntimeSharedConnectionDiagnostics
}

function emitDiagnostics(
  environmentId: string,
  state: RemoteRuntimeSharedConnectionDiagnostics['state']
): void {
  relayEdge.states.set(environmentId, state)
  for (const listener of relayEdge.listeners) {
    listener({ environmentId, diagnostics: diagnosticsOf(state) })
  }
}

vi.mock(
  '../../ipc/runtime-environments/connections/runtime-environment-request-connections',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    ensureRemoteRuntimeSharedControlConnection: (environmentId: string) => {
      relayEdge.connected.push(environmentId)
    },
    reconnectRemoteRuntimeSharedControlConnection: (environmentId: string) => {
      if (relayEdge.holdReconnect) {
        emitDiagnostics(environmentId, 'awaiting_ready')
      } else {
        emitDiagnostics(environmentId, 'ready')
      }
    },
    closeRemoteRuntimeRequestConnection: (environmentId: string) => {
      relayEdge.closed.push(environmentId)
      relayEdge.states.delete(environmentId)
    },
    getRemoteRuntimeSharedControlDiagnostics: (environmentId: string) => {
      const state = relayEdge.states.get(environmentId)
      return state ? diagnosticsOf(state) : null
    },
    sendRemoteRuntimeSharedControlRequest: () => Promise.reject(new Error('unused'))
  })
)
vi.mock(
  '../../ipc/runtime-environments/connections/runtime-environment-relay-link',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    clearRelayDialHolds: () => {}
  })
)
vi.mock(
  '../../ipc/runtime-environments/status/runtime-environment-diagnostics-broadcast',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    onRuntimeEnvironmentDiagnostics: (listener: DiagnosticsListener) => {
      relayEdge.listeners.add(listener)
      return () => relayEdge.listeners.delete(listener)
    }
  })
)

const { registerSharedBotHostsHandlers } = await import('../../ipc/shared-bot-hosts')

const PAIRED_HOST = nacl.box.keyPair()
const PAIRED_HOST_KEY = Buffer.from(PAIRED_HOST.publicKey).toString('base64')
// Same key in URL-safe unpadded Base64 to verify canonicalHostKeyB64 matching.
const PAIRED_HOST_KEY_URLSAFE = PAIRED_HOST_KEY.replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '')
const OTHER_HOST = nacl.box.keyPair()
const OTHER_HOST_KEY = Buffer.from(OTHER_HOST.publicKey).toString('base64')

// Fixed timestamps so the test never reads the machine's wall clock.
const FIXED_ACCEPTED_AT = 1_700_000_000_000
const FIXED_INVITE_EXPIRES_AT = 4_102_444_800_000

const dirs: string[] = []
let savedTeamSharingEnv: string | undefined

beforeEach(() => {
  savedTeamSharingEnv = process.env.ORCA_TEST_TEAM_SHARING
  process.env.ORCA_TEST_TEAM_SHARING = '1'
  relayEdge.connected.length = 0
  relayEdge.closed.length = 0
  relayEdge.states.clear()
  relayEdge.listeners.clear()
  relayEdge.holdReconnect = false
  ipcHandlers.clear()
  publishedStates.length = 0
})

afterEach(() => {
  setSharedHosts(null)
  if (savedTeamSharingEnv === undefined) {
    delete process.env.ORCA_TEST_TEAM_SHARING
  } else {
    process.env.ORCA_TEST_TEAM_SHARING = savedTeamSharingEnv
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function pairServer(userDataPath: string, name: string, publicKeyB64: string) {
  return addEnvironmentFromPairingCode(userDataPath, {
    name,
    pairingCode: encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:6768',
      deviceToken: `token-${name}`,
      publicKeyB64
    })
  })
}

async function seedAcceptedShare(
  userDataPath: string,
  args: { shareId: string; botId: string; botName: string; hostKey: string }
) {
  const store = new SharedBotHostStore(userDataPath)
  await store.load()
  const base = newSharedBotHostEntry({
    shareId: args.shareId,
    botId: args.botId,
    botName: args.botName,
    ownerName: 'Alpha Eng'
  })
  const offer = {
    v: 1 as const,
    relay: {
      v: 1 as const,
      directorUrl: 'https://director.example',
      cellUrl: 'https://cell.example',
      assignmentEpoch: 1,
      relayHostId: 'AbCdEf0123_-xyZ9',
      inviteToken: 'i'.repeat(43),
      e2eeFraming: 2 as const,
      inviteExpiresAt: FIXED_INVITE_EXPIRES_AT
    },
    hostPublicKeyB64: args.hostKey,
    deviceId: `device-${args.shareId}`,
    botId: args.botId
  }
  const sealedOffer = sealBotTeamShareOffer(NODE_PAIRED_E2EE_PRIMITIVES, {
    sealKey: base.sealKey.publicKeyB64,
    offer
  })
  const entry = { ...base, hostKey: args.hostKey, offer, acceptedAt: FIXED_ACCEPTED_AT }
  store.put(entry)
  await store.flushed()
  const mine: MineShare = {
    shareId: args.shareId,
    botId: args.botId,
    botName: args.botName,
    ownerName: 'Alpha Eng',
    hostOnline: true,
    state: 'ready',
    hostKey: args.hostKey,
    offers: [{ devicePublicKey: entry.deviceKey.publicKeyB64, sealedOffer }],
    held: []
  }
  return { entry, mine }
}

function makeCloud(readMine: () => MineShare[]): ConnectorCloud {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: shared-agent hosts read only these cloud members.
  return {
    readShares: async () => ({ ok: true, value: { v: 1, shares: readMine() } }),
    call: async () => ({ ok: true, value: { status: 'queued' } }),
    signedInAccount: () => 'acct-jinwoo',
    origin: () => 'https://cloud.example',
    invites: { up: false, listen: () => {}, stop: () => {} }
  } as unknown as ConnectorCloud
}

function startSharedHosts(userDataPath: string, readMine: () => MineShare[]) {
  const cloud = makeCloud(readMine)
  return registerSharedBotHostsHandlers({
    userDataPath,
    cloud: () => cloud,
    homes: { folderWorkspaceIds: () => [], deleteFolderWorkspace: async () => {} },
    phoneSharesChanged: () => {}
  })
}

async function listViaIpc(): Promise<SharedBotHostsState> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sharedBotHosts:list returns SharedBotHostsState.
  return (await ipcHandlers.get('sharedBotHosts:list')!({})) as SharedBotHostsState
}

describe('pairing wins over email share for the same host', () => {
  it('parks a matching share while paired (no listing, no Relay connect, no invite card) and un-parks it when pairing is removed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairing-wins-'))
    dirs.push(dir)
    // Paired server uses URL-safe unpadded Base64; share uses canonical padded Base64 of the same key.
    const paired = await pairServer(dir, 'm4-air', PAIRED_HOST_KEY_URLSAFE)
    const accepted = await seedAcceptedShare(dir, {
      shareId: 'share-paired',
      botId: 'bot-release',
      botName: 'Release Manager',
      hostKey: PAIRED_HOST_KEY
    })
    const pendingInvite: MineShare = {
      shareId: 'share-pending',
      botId: 'bot-triage',
      botName: 'Triage Agent',
      ownerName: 'Alpha Eng',
      hostOnline: true,
      state: 'needs-accept',
      hostKey: PAIRED_HOST_KEY,
      held: []
    }
    const unrelated = await seedAcceptedShare(dir, {
      shareId: 'share-other',
      botId: 'bot-other',
      botName: 'Other Host Agent',
      hostKey: OTHER_HOST_KEY
    })

    const mine: MineShare[] = [accepted.mine, pendingInvite, unrelated.mine]
    const hosts = startSharedHosts(dir, () => mine)
    try {
      await hosts.refresh()

      // Paired + shared: matching share is parked; unrelated share is unaffected and connects.
      const whilePaired = await listViaIpc()
      expect(whilePaired.hosts.map((host) => host.shareId)).toEqual(['share-other'])
      expect(whilePaired.requests).toEqual([])
      expect(relayEdge.connected).toEqual([unrelated.entry.environmentId])
      expect(sharedHostEnvironment(accepted.entry.environmentId)).toBeNull()
      expect(listSharedHostEnvironments().map((env) => env.id)).toEqual([
        unrelated.entry.environmentId
      ])
      // Parked share stays in keptEnvironmentIds so saved session state survives pairing cycles.
      const keptIds = await keptSharedHostEnvironmentIds()
      expect(keptIds?.has(accepted.entry.environmentId)).toBe(true)
      expect(keptIds?.has(unrelated.entry.environmentId)).toBe(true)

      // Paired + disconnected: server stays paired on disk, so the share remains parked with no dial.
      markRuntimeEnvironmentManuallyDisconnected(paired.id, 'user')
      await hosts.refresh()
      expect(hosts.state().hosts.map((host) => host.shareId)).toEqual(['share-other'])
      expect(hosts.state().requests).toEqual([])
      expect(relayEdge.connected).not.toContain(accepted.entry.environmentId)
      clearRuntimeEnvironmentManualDisconnect(paired.id)

      // Pairing removed: share row and pending invite appear right away, and Relay link starts.
      await removeEnvironment(dir, paired.id)
      notifyRuntimeEnvironmentCatalogChanged()

      await vi.waitFor(() => {
        expect(
          hosts
            .state()
            .hosts.map((host) => host.shareId)
            .sort()
        ).toEqual(['share-other', 'share-paired'])
      })
      await vi.waitFor(() => {
        expect(relayEdge.connected).toContain(accepted.entry.environmentId)
      })
      const afterUnpair = await listViaIpc()
      expect(afterUnpair.hosts.find((host) => host.shareId === 'share-paired')?.link).toBe('live')
      expect(afterUnpair.requests?.map((request) => request.shareId)).toEqual(['share-pending'])
      expect(sharedHostEnvironment(accepted.entry.environmentId)).not.toBeNull()
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })

  it('parks a share that was accepted and live before the server was paired, and stays quiet if revoked while paired', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairing-wins-after-accept-'))
    dirs.push(dir)
    const accepted = await seedAcceptedShare(dir, {
      shareId: 'share-before-pair',
      botId: 'bot-release',
      botName: 'Release Manager',
      hostKey: PAIRED_HOST_KEY
    })
    let mine: MineShare[] = [accepted.mine]
    const hosts = startSharedHosts(dir, () => mine)
    try {
      await hosts.refresh()
      expect(hosts.state().hosts.map((host) => host.shareId)).toEqual(['share-before-pair'])
      expect(relayEdge.connected).toEqual([accepted.entry.environmentId])

      // Now pair the same server: share gets parked and its Relay link closes.
      const paired = await pairServer(dir, 'm4-air', PAIRED_HOST_KEY)
      notifyRuntimeEnvironmentCatalogChanged()

      await vi.waitFor(() => {
        expect(hosts.state().hosts).toEqual([])
      })
      expect(relayEdge.closed).toContain(accepted.entry.environmentId)
      expect(sharedHostEnvironment(accepted.entry.environmentId)).toBeNull()
      // Entry stays safely on disk while parked.
      expect(hosts.store.get('share-before-pair')).toBeDefined()

      // Revoking the share while paired leaves nothing visible changed, and drops it from store.
      mine = []
      await hosts.refresh()
      expect(hosts.state().hosts).toEqual([])
      expect(hosts.store.get('share-before-pair')).toBeUndefined()

      // Removing pairing later does not resurrect the revoked share.
      await removeEnvironment(dir, paired.id)
      notifyRuntimeEnvironmentCatalogChanged()
      await hosts.reconcilePairedHostKeys()
      expect(hosts.state().hosts).toEqual([])
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })

  it('does not deadlock startup when a catalog change lands during the first paired-key read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairing-wins-startup-race-'))
    dirs.push(dir)
    await pairServer(dir, 'm4-air', PAIRED_HOST_KEY)
    const accepted = await seedAcceptedShare(dir, {
      shareId: 'share-paired',
      botId: 'bot-release',
      botName: 'Release Manager',
      hostKey: PAIRED_HOST_KEY
    })
    const hosts = startSharedHosts(dir, () => [accepted.mine])
    try {
      // Interleave a catalog-change broadcast immediately while startup's first key read is in flight.
      notifyRuntimeEnvironmentCatalogChanged()
      const listed = await listViaIpc()
      expect(listed).toMatchObject({ hosts: [], sharing: true })
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })

  it('connects right away on un-park even if a link object already exists, and does not recreate a link when pairing lands mid-dial', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairing-wins-unpark-race-'))
    dirs.push(dir)
    const accepted = await seedAcceptedShare(dir, {
      shareId: 'share-mid-dial',
      botId: 'bot-release',
      botName: 'Release Manager',
      hostKey: PAIRED_HOST_KEY
    })
    // Include a removed phone so `endRemovedPhones` would try to reach the host after `connect()`.
    const store = new SharedBotHostStore(dir)
    await store.load()
    store.put({
      ...accepted.entry,
      phones: [{ phoneDeviceId: 'phone-1', hostDeviceId: 'host-dev-1', removed: true }]
    })
    await store.flushed()

    // Hold the first Relay dial in flight, then pair the server while `advance()` is awaiting it.
    relayEdge.holdReconnect = true
    const hosts = startSharedHosts(dir, () => [accepted.mine])
    try {
      const refreshing = hosts.refresh()
      await vi.waitFor(() => {
        expect(relayEdge.connected).toEqual([accepted.entry.environmentId])
      })

      const paired = await pairServer(dir, 'm4-air', PAIRED_HOST_KEY)
      notifyRuntimeEnvironmentCatalogChanged()
      await refreshing
      await vi.waitFor(() => {
        expect(hosts.state().hosts).toEqual([])
      })
      // Mid-dial pairing closed the link and `advance()` did not recreate it in the link map.
      expect(relayEdge.closed).toContain(accepted.entry.environmentId)
      expect(hosts['links'].has('share-mid-dial')).toBe(false)

      // Even if a link object already sits in the map before unpairing, removing the pairing still
      // decides un-parking from the key-set change and dials Relay right away.
      hosts['linkFor'](hosts.store.get('share-mid-dial')!)
      expect(hosts['links'].has('share-mid-dial')).toBe(true)

      relayEdge.holdReconnect = false
      relayEdge.connected.length = 0
      await removeEnvironment(dir, paired.id)
      notifyRuntimeEnvironmentCatalogChanged()

      await vi.waitFor(() => {
        expect(relayEdge.connected).toContain(accepted.entry.environmentId)
      })
      expect(hosts.state().hosts.find((host) => host.shareId === 'share-mid-dial')?.link).toBe(
        'live'
      )
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })
})
