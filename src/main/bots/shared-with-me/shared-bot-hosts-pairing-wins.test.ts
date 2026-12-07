// Pairing wins on this Mac: when a shared agent's host is also paired on this computer, the share
// stays live in the catalog with `hidden: true` so open surfaces, federation, and phones keep
// working while Mac display lists, invite cards, and host-name lookups show only the paired server.
import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from '../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import {
  initializeActiveTeamProfile,
  observeActiveTeamProfile
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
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
import { publishRuntimeEnvironmentCatalogChanged } from '../../ipc/runtime-environments/catalog/runtime-environment-catalog-broadcast'
import { createOrchestrationEnvironmentTransport } from '../../ipc/runtime-environments/requests/orchestration-environment-transport'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { setPairedServerAccess } from '../../runtime/orchestration/db/federation/paired-server-asks-store'
import {
  removedServerRoutes,
  type PairedServerAsks
} from '../../runtime/orchestration/federation/paired-server-asks/paired-server-asks-pull'
import { peerMailPairing } from '../../runtime/orchestration/federation/peer-mail/peer-mail-delivery'
import { PeerMailRelay } from '../../runtime/orchestration/federation/peer-mail/peer-mail-relay'
import { recordPeerQuestionOut } from '../../runtime/orchestration/federation/peer-mail/peer-questions-out'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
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

const environmentStore =
  await import('../../../shared/remote-runtime/host-store/runtime-environment-store')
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
let savedAppEnv: AppEnvironment | null = null

beforeEach(() => {
  savedTeamSharingEnv = process.env.ORCA_TEST_TEAM_SHARING
  process.env.ORCA_TEST_TEAM_SHARING = '1'
  savedAppEnv = hasAppEnvironment() ? getAppEnvironment() : null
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
  vi.useRealTimers()
  vi.restoreAllMocks()
  setSharedHosts(null)
  if (savedAppEnv) {
    setAppEnvironment(savedAppEnv)
  }
  if (savedTeamSharingEnv === undefined) {
    delete process.env.ORCA_TEST_TEAM_SHARING
  } else {
    process.env.ORCA_TEST_TEAM_SHARING = savedTeamSharingEnv
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function installTempAppEnv(userDataPath: string): void {
  setAppEnvironment({
    getPath: () => userDataPath,
    getAppPath: () => userDataPath,
    getVersion: () => '1.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
}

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
  it('marks matching shares hidden on Mac while keeping phone listing and provisioning working, and un-hides on unpair with no phone change', async () => {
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

      // Mac publishes the hidden share with `hidden: true` (never dropped), hides the pending invite,
      // and leaves the unrelated share visible; host listing omits the hidden share.
      const whilePaired = await listViaIpc()
      expect(
        whilePaired.hosts
          .map((host) => ({ shareId: host.shareId, hidden: host.hidden }))
          .sort((a, b) => a.shareId.localeCompare(b.shareId))
      ).toEqual([
        { shareId: 'share-other', hidden: undefined },
        { shareId: 'share-paired', hidden: true }
      ])
      expect(whilePaired.requests).toEqual([])
      expect(listSharedHostEnvironments().map((env) => env.id)).toEqual([
        unrelated.entry.environmentId
      ])
      const keptIds = await keptSharedHostEnvironmentIds()
      expect(keptIds?.has(accepted.entry.environmentId)).toBe(true)
      expect(keptIds?.has(unrelated.entry.environmentId)).toBe(true)
      expect(sharedHostEnvironment(accepted.entry.environmentId)).not.toBeNull()

      // Phone still sees both shares and a newly paired phone can provision over the share link.
      const phoneListWhilePaired = hosts.phones.phoneShares()
      expect(phoneListWhilePaired.shares.map((share) => share.shareId).sort()).toEqual([
        'share-other',
        'share-paired'
      ])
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
      expect(hosts.state().hosts.find((host) => host.shareId === 'share-paired')?.hidden).toBe(true)
      expect(hosts.state().requests).toEqual([])
      clearRuntimeEnvironmentManualDisconnect(paired.id)

      // Pairing removed: Mac brings the share and invite back live right away; phone list is unchanged.
      phoneChanged.mockClear()
      await removeEnvironment(dir, paired.id)
      publishRuntimeEnvironmentCatalogChanged()

      await vi.waitFor(() => {
        expect(
          hosts.state().hosts.find((host) => host.shareId === 'share-paired')?.hidden
        ).toBeUndefined()
      })
      const afterUnpair = await listViaIpc()
      expect(afterUnpair.hosts.find((host) => host.shareId === 'share-paired')).toMatchObject({
        link: 'live'
      })
      expect(
        afterUnpair.hosts.find((host) => host.shareId === 'share-paired')?.hidden
      ).toBeUndefined()
      expect(afterUnpair.requests?.map((request) => request.shareId)).toEqual(['share-pending'])
      expect(hosts.phones.phoneShares()).toEqual(phoneListWhilePaired)
      expect(phoneChanged).not.toHaveBeenCalled()
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })

  it('hides a live share on pairing without retiring its status owner or closing its link, and drops both if revoked while paired', async () => {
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
      expect(
        hosts.state().hosts.map((host) => ({ id: host.shareId, hidden: host.hidden }))
      ).toEqual([{ id: 'share-before-pair', hidden: undefined }])
      expect(relayEdge.connected).toEqual([accepted.entry.environmentId])
      const phoneListBeforePair = hosts.phones.phoneShares()
      phoneChanged.mockClear()

      const paired = await pairServer(dir, 'team-server', PAIRED_HOST_KEY)
      publishRuntimeEnvironmentCatalogChanged()

      await vi.waitFor(() => {
        expect(
          hosts.state().hosts.find((host) => host.shareId === 'share-before-pair')?.hidden
        ).toBe(true)
      })
      expect(relayEdge.retiredStatusOwners).toEqual([])
      expect(relayEdge.closed).not.toContain(accepted.entry.environmentId)
      expect(hosts.phones.phoneShares()).toEqual(phoneListBeforePair)
      expect(phoneChanged).not.toHaveBeenCalled()
      expect(hosts.store.get('share-before-pair')).toBeDefined()

      const grant = await hosts.phones.provisionPhone('phone-after-pair', {
        shareId: 'share-before-pair',
        ...makePhoneProvisionParams()
      })
      expect(grant.shareId).toBe('share-before-pair')

      // Revoking the share while paired drops the store entry, closes the Relay link, and tells phones.
      mine = []
      await hosts.refresh()
      expect(hosts.state().hosts).toEqual([])
      expect(hosts.store.get('share-before-pair')).toBeUndefined()
      expect(relayEdge.closed).toContain(accepted.entry.environmentId)
      expect(hosts.phones.phoneShares().shares).toEqual([])
      expect(phoneChanged).toHaveBeenCalledTimes(1)

      await removeEnvironment(dir, paired.id)
      await hosts.pairedHostKeysChanged()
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
      publishRuntimeEnvironmentCatalogChanged()
      const listed = await listViaIpc()
      expect(listed).toMatchObject({
        sharing: true,
        hosts: [expect.objectContaining({ shareId: 'share-paired', hidden: true })]
      })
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
      expect(await hosts.phones.answer('share-phone-accept', true)).toBe(true)
      expect(hosts.store.get('share-phone-accept')).toBeDefined()
      expect(hosts.state().hosts).toEqual([
        expect.objectContaining({ shareId: 'share-phone-accept', hidden: true })
      ])
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })

  it('keeps peer questions and server ask routes alive across a failed pull when the share is hidden behind a paired server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairing-wins-federation-'))
    dirs.push(dir)
    installTempAppEnv(dir)
    const accepted = await seedAcceptedShare(dir, {
      shareId: 'share-fed',
      botId: 'agent-release',
      botName: 'Release Manager',
      hostKey: PAIRED_HOST_KEY
    })
    let mine: MineShare[] = [accepted.mine]
    const hosts = startSharedHosts(dir, () => mine)
    const db = new OrchestrationDb(':memory:')
    let relay: PeerMailRelay | null = null
    try {
      await hosts.refresh()
      const transport = createOrchestrationEnvironmentTransport()
      const shareEnvId = accepted.entry.environmentId
      const resolvedBefore = await transport.resolve(shareEnvId)

      const conversation = db.openHomePeerMailConversation({
        environmentId: shareEnvId,
        peerFingerprint: peerMailPairing(resolvedBefore),
        localParty: 'term_asker',
        localPaneKey: null
      })
      recordPeerQuestionOut(db, {
        messageId: 'msg_q_hidden',
        conversationId: conversation.conversation_id,
        environmentId: shareEnvId,
        peerFingerprint: peerMailPairing(resolvedBefore),
        asker: 'term_asker'
      })
      setPairedServerAccess(db, {
        serverKey: resolvedBefore.peerFingerprint,
        environmentId: shareEnvId,
        state: 'allowed'
      })

      // Pair the same host: share becomes hidden and leaves transport.list(), yet remains present.
      const paired = await pairServer(dir, 'team-server', PAIRED_HOST_KEY)
      publishRuntimeEnvironmentCatalogChanged()
      await vi.waitFor(() => {
        expect(hosts.state().hosts.find((host) => host.shareId === 'share-fed')?.hidden).toBe(true)
      })
      const listedIds = (await transport.list!()).map((entry) => entry.environmentId)
      expect(listedIds).toEqual([paired.id])
      expect(await transport.hasEnvironment!(shareEnvId)).toBe(true)

      // Route-retire guard keeps the hidden share's route when absent from transport.list().
      const shareAsks: PairedServerAsks = {
        environmentId: shareEnvId,
        serverName: 'Release Manager',
        serverKey: resolvedBefore.peerFingerprint,
        pairing: peerMailPairing(resolvedBefore),
        wire: { session: 'session-1', installationId: 'inst-local', name: 'Local Mac' }
      }
      expect(await removedServerRoutes(db, shareAsks, new Set(listedIds), transport)).toEqual([])

      let pullCalls = 0
      const notified: string[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PeerMailRelay reads only these runtime methods.
      const runtime = {
        getRuntimeId: () => 'rt-local',
        readMachineName: () => 'Local Mac',
        getOrchestrationDb: () => db,
        getLiveTerminalPaneKey: () => null,
        getTerminalHandleForPaneKey: () => null,
        notifyMessageArrived: (handle: string) => void notified.push(handle),
        notifyPeerMailReturned: () => {},
        notifyPairedServerCardsChanged: () => {},
        notifyBotsChanged: () => {},
        bots: { enabled: () => true, list: () => [] },
        resolveOrchestrationWorkerServer: (selector: string) => transport.resolve(selector),
        callOrchestrationWorkerServer: async (_selector: string, method: string) => {
          if (method === 'status.get') {
            return {
              capabilities: [ORCHESTRATION_CLIENT_AGENT_ASKS_RUNTIME_CAPABILITY],
              hostPlatform: 'darwin',
              hostDescriptor: { installationId: 'inst-team-server' }
            }
          }
          pullCalls += 1
          throw new Error('runtime_unavailable')
        }
      } as unknown as OrcaRuntimeService

      // A failing pull on the hidden share must not falsely settle the pending peer question.
      relay = new PeerMailRelay(runtime, () => transport)
      relay.ensure(shareEnvId)
      await vi.waitFor(() => expect(pullCalls).toBeGreaterThanOrEqual(1))
      relay.stop()

      const questionRow = db.db
        .prepare('SELECT awaiting FROM peer_questions_out WHERE message_id = ?')
        .get('msg_q_hidden')
      expect(questionRow).toEqual({ awaiting: 1 })
      expect(db.getAllMessagesForHandle('term_asker')).toEqual([])
      expect(notified).toEqual([])

      // Real share revocation flips hasEnvironment to false, retires the route, and settles the question.
      mine = []
      await hosts.refresh()
      expect(await transport.hasEnvironment!(shareEnvId)).toBe(false)
      expect(await removedServerRoutes(db, shareAsks, new Set(listedIds), transport)).toEqual([
        shareEnvId
      ])
      relay.ensure(shareEnvId)
      await vi.waitFor(() => {
        const settled = db.db
          .prepare('SELECT awaiting FROM peer_questions_out WHERE message_id = ?')
          .get('msg_q_hidden')
        expect(settled).toEqual({ awaiting: null })
      })
      expect(db.getAllMessagesForHandle('term_asker')[0]?.body).toContain(
        "was removed from this Orca's paired servers"
      )
    } finally {
      relay?.stop()
      db.close()
      hosts.stop()
      await hosts.flushed()
    }
  })

  it('skips paired-key reads when team sharing is off, backs off and caps retries on failure, and stops after hosts.stop()', async () => {
    const dirOff = mkdtempSync(join(tmpdir(), 'pairing-wins-retry-off-'))
    dirs.push(dirOff)
    writeFileSync(getEnvironmentStorePath(dirOff), '{corrupt-json')
    delete process.env.ORCA_TEST_TEAM_SHARING

    const listSpy = vi.spyOn(environmentStore, 'listEnvironments')
    const hostsOff = startSharedHosts(dirOff, () => [])
    try {
      await hostsOff.ready()
      expect(listSpy).not.toHaveBeenCalled()
    } finally {
      hostsOff.stop()
      await hostsOff.flushed()
    }

    // With sharing on and an unreadable store, retries back off (2s, 4s, 8s, 16s, 32s) and cap at 5.
    process.env.ORCA_TEST_TEAM_SHARING = '1'
    vi.useFakeTimers()
    listSpy.mockClear()
    listSpy.mockRejectedValue(new Error('unreadable store'))

    const dirCap = mkdtempSync(join(tmpdir(), 'pairing-wins-retry-cap-'))
    dirs.push(dirCap)
    const hostsCap = startSharedHosts(dirCap, () => [])
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(listSpy).toHaveBeenCalledTimes(1)

      for (const [index, delayMs] of [2_000, 4_000, 8_000, 16_000, 32_000].entries()) {
        await vi.advanceTimersByTimeAsync(delayMs - 1)
        expect(listSpy).toHaveBeenCalledTimes(index + 1)
        await vi.advanceTimersByTimeAsync(1)
        expect(listSpy).toHaveBeenCalledTimes(index + 2)
      }

      // Past the cap: no further retries ever fire.
      await vi.advanceTimersByTimeAsync(600_000)
      expect(listSpy).toHaveBeenCalledTimes(6)
    } finally {
      hostsCap.stop()
    }

    // Calling hosts.stop() immediately cancels any pending retry timer.
    listSpy.mockClear()
    const dirStop = mkdtempSync(join(tmpdir(), 'pairing-wins-retry-stop-'))
    dirs.push(dirStop)
    const hostsStop = startSharedHosts(dirStop, () => [])
    await vi.advanceTimersByTimeAsync(0)
    expect(listSpy).toHaveBeenCalledTimes(1)
    hostsStop.stop()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(listSpy).toHaveBeenCalledTimes(1)
  })

  it('waits for the enabling paired-key read before answering sharedBotHosts:list when team sharing turns on after startup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pairing-wins-enable-barrier-'))
    dirs.push(dir)
    const paired = await pairServer(dir, 'team-server', PAIRED_HOST_KEY)
    const accepted = await seedAcceptedShare(dir, {
      shareId: 'share-enable',
      botId: 'agent-release',
      botName: 'Release Manager',
      hostKey: PAIRED_HOST_KEY
    })

    // Start with team sharing OFF so startup performs no paired-key read.
    delete process.env.ORCA_TEST_TEAM_SHARING
    const profile = {
      id: 'prof-test',
      name: 'Test',
      avatar: { kind: 'initials' as const, initials: 'T', color: 'neutral' as const },
      kind: 'local' as const,
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: 1
    }
    initializeActiveTeamProfile(dir, profile)

    const hosts = startSharedHosts(dir, () => [accepted.mine])
    try {
      await hosts.ready()
      expect(await listViaIpc()).toEqual({ hosts: [], sharing: false, requests: [] })

      // Hold the enabling paired-key read open while team sharing switches on.
      let releaseRead: (
        envs: Awaited<ReturnType<typeof environmentStore.listEnvironments>>
      ) => void = () => {}
      const listSpy = vi.spyOn(environmentStore, 'listEnvironments').mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseRead = resolve
          })
      )

      process.env.ORCA_TEST_TEAM_SHARING = '1'
      observeActiveTeamProfile(dir, profile)
      await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1))

      // Calling sharedBotHosts:list while the enabling read is pending must wait, not flash unhidden.
      let settled: SharedBotHostsState | null = null
      const pendingList = listViaIpc().then((state) => {
        settled = state
        return state
      })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(settled).toBeNull()

      releaseRead([paired])
      const afterEnable = await pendingList
      expect(afterEnable.hosts).toEqual([
        expect.objectContaining({ shareId: 'share-enable', hidden: true })
      ])

      // A failing enabling read must still settle sharedBotHosts:list without waiting on retries.
      delete process.env.ORCA_TEST_TEAM_SHARING
      observeActiveTeamProfile(dir, profile)
      await vi.waitFor(() => expect(hosts.state().sharing).toBe(false))

      listSpy.mockRejectedValueOnce(new Error('temporary read failure'))
      process.env.ORCA_TEST_TEAM_SHARING = '1'
      observeActiveTeamProfile(dir, profile)
      await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2))
      const afterFailedEnable = await listViaIpc()
      expect(afterFailedEnable.sharing).toBe(true)
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })
})
