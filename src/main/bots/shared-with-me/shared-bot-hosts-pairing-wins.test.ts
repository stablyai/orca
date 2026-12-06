// Pairing wins on this Mac: when a shared agent's host is already paired on this computer, the share
// is hidden from this Mac's listing, invite cards, and host-name lookups, while its Relay link stays
// alive so phones paired to this Mac keep direct access and new phones can still be provisioned.
import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BOT_SHARE_PROVISION_PHONE_METHOD,
  BotShareProvisionPhoneParams
} from '../../../shared/bots/bot-share-phone'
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
import {
  hashRelayCredential,
  mintRelayCredential
} from '../../../shared/remote-runtime/relay/relay-credential-hash'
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
  const retiredStatusOwners: string[] = []
  const requests: { environmentId: string; method: string; params: unknown }[] = []
  const states = new Map<string, RemoteRuntimeSharedConnectionDiagnostics['state']>()
  const listeners = new Set<DiagnosticsListener>()
  let requestHandler:
    | ((environmentId: string, method: string, params: unknown) => Promise<unknown>)
    | null = null
  return {
    connected,
    closed,
    retiredStatusOwners,
    requests,
    states,
    listeners,
    get requestHandler() {
      return requestHandler
    },
    set requestHandler(
      value: ((environmentId: string, method: string, params: unknown) => Promise<unknown>) | null
    ) {
      requestHandler = value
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
      emitDiagnostics(environmentId, 'ready')
    },
    closeRemoteRuntimeRequestConnection: (environmentId: string) => {
      relayEdge.closed.push(environmentId)
      relayEdge.states.delete(environmentId)
    },
    retireRuntimeEnvironmentStatusOwner: (environmentId: string) => {
      relayEdge.retiredStatusOwners.push(environmentId)
    },
    getRemoteRuntimeSharedControlDiagnostics: (environmentId: string) => {
      const state = relayEdge.states.get(environmentId)
      return state ? diagnosticsOf(state) : null
    },
    sendRemoteRuntimeSharedControlRequest: (
      environmentId: string,
      _paired: unknown,
      method: string,
      params: unknown
    ) => {
      relayEdge.requests.push({ environmentId, method, params })
      return relayEdge.requestHandler
        ? relayEdge.requestHandler(environmentId, method, params)
        : Promise.reject(new Error('unused'))
    }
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
  relayEdge.retiredStatusOwners.length = 0
  relayEdge.requests.length = 0
  relayEdge.states.clear()
  relayEdge.listeners.clear()
  relayEdge.requestHandler = null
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
    ownerName: 'Owner Alpha'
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
    ownerName: 'Owner Alpha',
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
    signedInAccount: () => 'acct-member-a',
    origin: () => 'https://cloud.example',
    invites: { up: false, listen: () => {}, stop: () => {} }
  } as unknown as ConnectorCloud
}

function startSharedHosts(
  userDataPath: string,
  readMine: () => MineShare[],
  phoneSharesChanged: () => void = () => {}
) {
  const cloud = makeCloud(readMine)
  return registerSharedBotHostsHandlers({
    userDataPath,
    cloud: () => cloud,
    homes: { folderWorkspaceIds: () => [], deleteFolderWorkspace: async () => {} },
    phoneSharesChanged
  })
}

function makePhoneProvisionParams() {
  const device = nacl.sign.keyPair()
  const seal = nacl.box.keyPair()
  const credential = mintRelayCredential(nacl.randomBytes).token
  return {
    devicePublicKey: Buffer.from(device.publicKey).toString('base64'),
    sealKey: Buffer.from(seal.publicKey).toString('base64'),
    credentialHash: hashRelayCredential(credential)
  }
}

function installPhoneProvisionResponder(hostKey: string, agentId: string): void {
  relayEdge.requestHandler = async (_environmentId, method, params) => {
    if (method !== BOT_SHARE_PROVISION_PHONE_METHOD) {
      return { id: 'req-1', ok: false, error: { code: 'method_not_found', message: 'unused' } }
    }
    const { sealKey } = BotShareProvisionPhoneParams.parse(params)
    const sealedOffer = sealBotTeamShareOffer(NODE_PAIRED_E2EE_PRIMITIVES, {
      sealKey,
      offer: {
        v: 1,
        relay: {
          v: 1,
          directorUrl: 'https://director.example',
          cellUrl: 'https://cell.example',
          assignmentEpoch: 1,
          relayHostId: 'AbCdEf0123_-xyZ9',
          inviteToken: 'p'.repeat(43),
          e2eeFraming: 2,
          inviteExpiresAt: FIXED_INVITE_EXPIRES_AT
        },
        hostPublicKeyB64: hostKey,
        deviceId: 'phone-host-device-1',
        botId: agentId
      }
    })
    return { id: 'req-1', ok: true, result: { deviceId: 'phone-host-device-1', sealedOffer } }
  }
}

async function listViaIpc(): Promise<SharedBotHostsState> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sharedBotHosts:list returns SharedBotHostsState.
  return (await ipcHandlers.get('sharedBotHosts:list')!({})) as SharedBotHostsState
}

describe('pairing wins on Mac while phones keep direct shares', () => {
  it('hides matching shares from Mac UI while keeping phone listing and new-phone provisioning working, and un-hides on unpair with no phone change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairing-wins-'))
    dirs.push(dir)
    // Paired server uses URL-safe unpadded Base64; share uses canonical padded Base64 of the same key.
    const paired = await pairServer(dir, 'team-server', PAIRED_HOST_KEY_URLSAFE)
    const accepted = await seedAcceptedShare(dir, {
      shareId: 'share-paired',
      botId: 'agent-release',
      botName: 'Release Manager',
      hostKey: PAIRED_HOST_KEY
    })
    const pendingInvite: MineShare = {
      shareId: 'share-pending',
      botId: 'agent-triage',
      botName: 'Triage Agent',
      ownerName: 'Owner Alpha',
      hostOnline: true,
      state: 'needs-accept',
      hostKey: PAIRED_HOST_KEY,
      held: []
    }
    const unrelated = await seedAcceptedShare(dir, {
      shareId: 'share-other',
      botId: 'agent-other',
      botName: 'Other Host Agent',
      hostKey: OTHER_HOST_KEY
    })

    const phoneChanged = vi.fn()
    installPhoneProvisionResponder(PAIRED_HOST_KEY, 'agent-release')
    const mine: MineShare[] = [accepted.mine, pendingInvite, unrelated.mine]
    const hosts = startSharedHosts(dir, () => mine, phoneChanged)
    try {
      await hosts.refresh()

      // Mac UI hides the matching share and its pending invite; unrelated share is unaffected.
      const whilePaired = await listViaIpc()
      expect(whilePaired.hosts.map((host) => host.shareId)).toEqual(['share-other'])
      expect(whilePaired.requests).toEqual([])
      expect(listSharedHostEnvironments().map((env) => env.id)).toEqual([
        unrelated.entry.environmentId
      ])
      expect(await hosts.accept('share-pending')).toBe(false)
      // Hidden share stays in keptEnvironmentIds and keeps its Relay link available for phones.
      const keptIds = await keptSharedHostEnvironmentIds()
      expect(keptIds?.has(accepted.entry.environmentId)).toBe(true)
      expect(keptIds?.has(unrelated.entry.environmentId)).toBe(true)
      expect(sharedHostEnvironment(accepted.entry.environmentId)).not.toBeNull()

      // Phone still sees both shares (with hostKey) and a newly paired phone can provision over the share link.
      const phoneListWhilePaired = hosts.phones.phoneShares()
      expect(phoneListWhilePaired.shares.map((share) => share.shareId).sort()).toEqual([
        'share-other',
        'share-paired'
      ])
      expect(
        phoneListWhilePaired.shares.find((share) => share.shareId === 'share-paired')?.hostKey
      ).toBe(PAIRED_HOST_KEY)
      expect(phoneListWhilePaired.requests?.map((request) => request.shareId)).toEqual([
        'share-pending'
      ])

      const grant = await hosts.phones.provisionPhone('phone-new-1', {
        shareId: 'share-paired',
        ...makePhoneProvisionParams()
      })
      expect(grant).toMatchObject({
        v: 1,
        shareId: 'share-paired',
        botId: 'agent-release',
        hostKey: PAIRED_HOST_KEY
      })
      expect(relayEdge.requests.map((req) => req.method)).toContain(
        BOT_SHARE_PROVISION_PHONE_METHOD
      )

      // Paired + disconnected: server stays paired on disk, so the share stays hidden on Mac.
      markRuntimeEnvironmentManuallyDisconnected(paired.id, 'user')
      await hosts.refresh()
      expect(hosts.state().hosts.map((host) => host.shareId)).toEqual(['share-other'])
      expect(hosts.state().requests).toEqual([])
      clearRuntimeEnvironmentManualDisconnect(paired.id)

      // Pairing removed: Mac shows the share and invite right away; phone list does not change.
      phoneChanged.mockClear()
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
      const afterUnpair = await listViaIpc()
      expect(afterUnpair.hosts.find((host) => host.shareId === 'share-paired')?.link).toBe('live')
      expect(afterUnpair.requests?.map((request) => request.shareId)).toEqual(['share-pending'])
      expect(hosts.phones.phoneShares()).toEqual(phoneListWhilePaired)
      expect(phoneChanged).not.toHaveBeenCalled()
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })

  it('hides a previously live share on Mac when the server is paired without dropping phones, and drops both if revoked while paired', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairing-wins-after-accept-'))
    dirs.push(dir)
    const accepted = await seedAcceptedShare(dir, {
      shareId: 'share-before-pair',
      botId: 'agent-release',
      botName: 'Release Manager',
      hostKey: PAIRED_HOST_KEY
    })
    let mine: MineShare[] = [accepted.mine]
    const phoneChanged = vi.fn()
    installPhoneProvisionResponder(PAIRED_HOST_KEY, 'agent-release')
    const hosts = startSharedHosts(dir, () => mine, phoneChanged)
    try {
      await hosts.refresh()
      expect(hosts.state().hosts.map((host) => host.shareId)).toEqual(['share-before-pair'])
      expect(relayEdge.connected).toEqual([accepted.entry.environmentId])
      const phoneListBeforePair = hosts.phones.phoneShares()
      phoneChanged.mockClear()

      // Pair the same server on Mac: share hides from Mac UI and retires its renderer status owner,
      // while keeping its Relay link open and leaving the phone's share list untouched.
      const paired = await pairServer(dir, 'team-server', PAIRED_HOST_KEY)
      notifyRuntimeEnvironmentCatalogChanged()

      await vi.waitFor(() => {
        expect(hosts.state().hosts).toEqual([])
      })
      expect(relayEdge.retiredStatusOwners).toContain(accepted.entry.environmentId)
      expect(relayEdge.closed).not.toContain(accepted.entry.environmentId)
      expect(hosts.phones.phoneShares()).toEqual(phoneListBeforePair)
      expect(phoneChanged).not.toHaveBeenCalled()
      expect(hosts.store.get('share-before-pair')).toBeDefined()

      // A new phone pairing after the Mac paired the server can still be provisioned.
      const grant = await hosts.phones.provisionPhone('phone-after-pair', {
        shareId: 'share-before-pair',
        ...makePhoneProvisionParams()
      })
      expect(grant.shareId).toBe('share-before-pair')

      // Revoking the share while paired keeps Mac quiet, drops the store entry, closes the Relay link,
      // and notifies phones that the share ended.
      mine = []
      await hosts.refresh()
      expect(hosts.state().hosts).toEqual([])
      expect(hosts.store.get('share-before-pair')).toBeUndefined()
      expect(relayEdge.closed).toContain(accepted.entry.environmentId)
      expect(hosts.phones.phoneShares().shares).toEqual([])
      expect(phoneChanged).toHaveBeenCalledTimes(1)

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
    await pairServer(dir, 'team-server', PAIRED_HOST_KEY)
    const accepted = await seedAcceptedShare(dir, {
      shareId: 'share-paired',
      botId: 'agent-release',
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

  it('allows a phone to accept a pending invite even while its Mac hides the invite behind a paired server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairing-wins-phone-accept-'))
    dirs.push(dir)
    await pairServer(dir, 'team-server', PAIRED_HOST_KEY)
    const pendingInvite: MineShare = {
      shareId: 'share-phone-accept',
      botId: 'agent-triage',
      botName: 'Triage Agent',
      ownerName: 'Owner Alpha',
      hostOnline: true,
      state: 'needs-accept',
      hostKey: PAIRED_HOST_KEY,
      held: []
    }
    const hosts = startSharedHosts(dir, () => [pendingInvite])
    try {
      await hosts.refresh()
      expect(hosts.state().requests).toEqual([])
      expect(await hosts.accept('share-phone-accept')).toBe(false)
      expect(await hosts.phones.answer('share-phone-accept', true)).toBe(true)
      expect(hosts.store.get('share-phone-accept')).toBeDefined()
      // Still hidden from Mac UI while paired.
      expect(hosts.state().hosts).toEqual([])
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })
})
