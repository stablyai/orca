import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { createDefaultLocalOrcaProfile } from '../../../../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { createPairedE2EEClientHandshake } from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import { pairedRuntimeConnectionFromOffer } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../../../shared/remote-runtime/pairing/pairing'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import { RemoteRuntimeRequestConnection } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-connection'
import { ArtifactCloudService } from '../../../../artifacts/artifact-cloud-service'
import { initializeActiveTeamProfile } from '../../../../orca-profiles/cloud-auth/active-team-capabilities'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'
import { OrcaRuntimeRpcServer } from '../../server/runtime-rpc'
import { CLIENT_UI_METHODS } from './client-ui'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

const paired: RpcCallerScope = { kind: 'runtime-paired', grants: [] }
const patch = { artifactSharingEnabled: true }
let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-artifact-sharing-'))
})

afterEach(async () => {
  initializeActiveTeamProfile(directory, createDefaultLocalOrcaProfile(1))(undefined)
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

function makeHost() {
  const dataFile = join(directory, 'state.json')
  const store = createSqliteTestStore(Store, { dataFile })
  store.updateSettings({ artifactSharingEnabled: false })
  const runtime = new OrcaRuntimeService(store)
  return {
    runtime,
    startArtifacts: () =>
      runtime.artifacts.setService(
        new ArtifactCloudService(
          directory,
          () => store.getSettings().artifactSharingEnabled === true
        )
      ),
    readPersistedGrant: () => {
      store.flushOrThrow()
      return readPersistedState(dataFile).settings.artifactSharingEnabled
    },
    call: (callerScope: RpcCallerScope, method: string, params?: unknown) =>
      new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
        { id: 'settings', authToken: 'test', method, params },
        {
          callerScope,
          pairedDeviceId: 'device-1',
          clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
        }
      )
  }
}

async function exchange(socket: WebSocket, message: string): Promise<string> {
  const reply = once(socket, 'message', { signal: AbortSignal.timeout(5_000) })
  socket.send(message)
  const [data]: unknown[] = await reply
  if (!Buffer.isBuffer(data)) {
    throw new Error('Expected a WebSocket message')
  }
  return data.toString('utf8')
}

it('refuses publishing changes from a browser and persists paired desktop consent', async () => {
  const { runtime, startArtifacts, readPersistedGrant, call } = makeHost()
  await expect(call(paired, 'settings.update', patch)).resolves.toMatchObject({
    ok: false,
    error: { code: 'sharing_unavailable_on_host' }
  })
  await expect(call(paired, 'settings.get')).resolves.toMatchObject({ ok: true })
  expect(runtime.getClientSettings()).not.toHaveProperty('artifactSharingEnabled')

  startArtifacts()
  await expect(call({ kind: 'mobile' }, 'settings.update', patch)).resolves.toMatchObject({
    ok: false
  })
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: directory,
    enableWebSocket: true,
    wsPort: 0,
    methods: CLIENT_UI_METHODS
  })
  await server.start()
  try {
    const offer = server.createPairingOffer({ address: '127.0.0.1', name: 'Paired device' })
    const pairing = offer.available && parsePairingCode(offer.pairingUrl)
    if (!pairing) {
      throw new Error('Test pairing unavailable')
    }
    const connection = pairedRuntimeConnectionFromOffer(pairing)
    const handshake = createPairedE2EEClientHandshake({
      primitives: NODE_PAIRED_E2EE_PRIMITIVES,
      hostPublicKeyB64: connection.hostPublicKeyB64,
      framing: 'v2',
      transport: 'direct',
      v2TokenCapabilities: true
    })
    const browser = new WebSocket(connection.endpoint, { origin: 'https://orca.example.test' })
    const desktop = new RemoteRuntimeRequestConnection(
      connection,
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    )
    // The orca CLI reaches a host with the desktop's own pairing.
    const cli = new RemoteRuntimeRequestConnection(connection, [CLI_AGENT_CALLER_CLIENT_CAPABILITY])
    try {
      await once(browser, 'open', { signal: AbortSignal.timeout(5_000) })
      expect(handshake.acceptReadyText(await exchange(browser, handshake.helloText()))).toBe(
        'accepted'
      )
      const auth = await handshake.sealAuth(connection.credential, {
        clientCapabilities: WEB_RUNTIME_CLIENT_CAPABILITIES
      })
      const authentication = handshake.channel.openText(await exchange(browser, auth))
      expect(handshake.classifyAuthReply(authentication ?? '')).toMatchObject({
        kind: 'authenticated'
      })

      async function callBrowser(method: string, params?: unknown): Promise<unknown> {
        const request = handshake.channel.sealText(JSON.stringify({ id: method, method, params }))
        return JSON.parse(handshake.channel.openText(await exchange(browser, request)) ?? '')
      }
      await expect(callBrowser('settings.get')).resolves.toMatchObject({
        ok: true,
        result: { settings: { artifactSharingEnabled: false, artifactSharingBlockedByTeam: false } }
      })
      await expect(callBrowser('settings.update', patch)).resolves.toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: 'Change this setting from the Orca desktop app.'
        }
      })
      await expect(cli.request('settings.update', patch, 5_000)).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid_argument' }
      })
      expect(readPersistedGrant()).toBe(false)
      await expect(desktop.request('settings.update', patch, 5_000)).resolves.toMatchObject({
        ok: true,
        result: { settings: { artifactSharingEnabled: true } }
      })
      expect(readPersistedGrant()).toBe(true)
    } finally {
      browser.close()
      desktop.close()
      cli.close()
    }
  } finally {
    await server.stop()
  }
})

it('obeys the receiving host team policy before persisting consent', async () => {
  const { startArtifacts, readPersistedGrant, call } = makeHost()
  startArtifacts()
  const cloud = {
    userId: 'user_1',
    cloudProfileId: 'cloud_1',
    email: 'member@example.test',
    linkedAt: 1,
    activeOrgId: 'org_1'
  }
  initializeActiveTeamProfile(directory, { ...createDefaultLocalOrcaProfile(1), cloud })({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities: {
      flags: { team_settings: true, [ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing]: false },
      teamPolicy: { orgIds: ['org_1'] },
      refreshedAt: 1
    }
  })
  await expect(call(paired, 'settings.get')).resolves.toMatchObject({
    ok: true,
    result: { settings: { artifactSharingEnabled: false, artifactSharingBlockedByTeam: true } }
  })
  await expect(call(paired, 'settings.update', patch)).resolves.toMatchObject({
    ok: false,
    error: { message: 'Artifact sharing is turned off by your team.' }
  })
  expect(readPersistedGrant()).toBe(false)
})
