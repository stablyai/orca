// A teammate viewing the owner's or another teammate's workspace on a shared agent's host:
// reaches the host over Relay through the real paired path so tabs/terminals/chats work,
// without ever creating a RuntimeHostStatusOwner, stamping sharedHost: true, or publishing
// any status snapshot for the teammate-view environment id.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, expect, it, vi } from 'vitest'
import type * as NodeRelayPlatform from '../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform'
import { setSharedHosts } from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { parseRuntimeRelayEndpoint } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { SharedBotHosts } from '../../../bots/shared-with-me/shared-bot-hosts'
import { keptSharedHostRegistry } from '../../../bots/shared-with-me/shared-bot-host-key'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'
import {
  OTHER,
  rig,
  settleTeammateRig,
  TEAMMATE
} from '../../../bots/team-share/teammate-tabs.test-support'
import {
  RELAY_TEST_INVITE,
  startHostOverRelay
} from '../../../runtime/rpc/testing/relay-runtime-host.test-fixtures'
import { ALL_RPC_METHODS } from '../../../runtime/rpc/methods/rpc-method-registry'
import {
  closeRemoteRuntimeRequestConnection,
  getOwnedRuntimeEnvironmentStatusOwner,
  getRemoteRuntimeSharedControlDiagnostics,
  getRuntimeEnvironmentStatusOwner,
  getRuntimeEnvironmentStatusSnapshots
} from '../connections/runtime-environment-request-connections'
import { onRuntimeEnvironmentStatusPublished } from '../status/runtime-environment-status-owner'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from '../requests/runtime-environment-transport-routing'
import type { RuntimeHostStatusSnapshot } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

withTeamSharingOn()

const cell = vi.hoisted((): { url: string; dialed: string[] } => ({ url: '', dialed: [] }))
vi.mock(
  '../../../../shared/remote-runtime/relay/client/node/node-relay-client-platform',
  async (actual) => {
    const real = (await actual<typeof NodeRelayPlatform>()).NODE_RELAY_CLIENT_PLATFORM
    return {
      NODE_RELAY_CLIENT_PLATFORM: {
        ...real,
        createSocket: (url: string, events: Parameters<typeof real.createSocket>[1]) => {
          cell.dialed.push(new URL(url).host)
          return real.createSocket(url.replace(/^wss:\/\/[^/]+/, cell.url), events)
        }
      }
    }
  }
)

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  setSharedHosts(null)
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await settleTeammateRig()
})

const SHARE_ENVIRONMENT_ID = '359e6958-062e-434e-ac1b-9f7932b2cea4'

it('serves a teammate view over Relay without creating a status owner or publishing a sharedHost snapshot', async () => {
  const r = await rig()
  let shareDeviceId = ''
  const host = await startHostOverRelay(cleanups, {
    relayDeviceId: () => shareDeviceId,
    runtime: r.runtime,
    methods: ALL_RPC_METHODS
  })
  cell.url = host.cell.url
  host.cellState.dialedHosts = cell.dialed

  const key = nacl.sign.keyPair()
  const shareDevice = await host.server.getBotShareDevices()!.add({
    botId: TEAMMATE.botId,
    accountId: TEAMMATE.accountId,
    scope: 'runtime',
    devicePublicKeyB64: Buffer.from(key.publicKey).toString('base64')
  })
  shareDeviceId = shareDevice.deviceId

  const userDataPath = mkdtempSync(join(tmpdir(), 'teammate-view-shared-'))
  cleanups.push(() => rmSync(userDataPath, { recursive: true, force: true }))

  const hosts = new SharedBotHosts({
    userDataPath,
    account: () => TEAMMATE.accountId,
    cloud: () => null,
    publish: () => {}
  })
  await hosts.ready()
  const reach = parseRuntimeRelayEndpoint(host.connection.endpoint)!
  hosts.store.put({
    shareId: 'share-1',
    environmentId: SHARE_ENVIRONMENT_ID,
    botId: TEAMMATE.botId,
    botName: 'Workspace Helper',
    ownerName: 'Jinwoo Hong',
    deviceKey: {
      publicKeyB64: Buffer.from(key.publicKey).toString('base64'),
      secretKeyB64: Buffer.from(key.secretKey).toString('base64')
    },
    sealKey: { publicKeyB64: 's', secretKeyB64: 's' },
    offer: {
      v: 1,
      botId: TEAMMATE.botId,
      relay: {
        v: 1,
        directorUrl: 'https://relay.test',
        cellUrl: reach.cellUrl,
        assignmentEpoch: 1,
        relayHostId: reach.relayHostId,
        e2eeFraming: 2,
        inviteToken: RELAY_TEST_INVITE,
        inviteExpiresAt: reach.inviteExpiresAt
      },
      hostPublicKeyB64: host.connection.hostPublicKeyB64,
      deviceId: shareDevice.deviceId
    },
    held: [],
    phones: []
  })
  setSharedHosts(
    keptSharedHostRegistry(
      hosts.store,
      () => hosts.listed(),
      () => hosts.ready()
    )
  )

  const ownerViewKey = personWorkspaceKey({
    folderWorkspaceId: r.folderId,
    botId: TEAMMATE.botId,
    accountId: OWNER_VIEW_ACCOUNT
  })
  const ownerViewEnv = teammateViewOwner(ownerViewKey)
  const otherViewKey = personWorkspaceKey({
    folderWorkspaceId: r.folderId,
    botId: OTHER.botId,
    accountId: OTHER.accountId
  })
  const otherViewEnv = teammateViewOwner(otherViewKey)
  cleanups.push(() => {
    closeRemoteRuntimeRequestConnection(ownerViewEnv)
    closeRemoteRuntimeRequestConnection(otherViewEnv)
    closeRemoteRuntimeRequestConnection(SHARE_ENVIRONMENT_ID)
  })

  const publishedSnapshots: RuntimeHostStatusSnapshot[] = []
  const stopPublished = onRuntimeEnvironmentStatusPublished((snapshot) => {
    publishedSnapshots.push(snapshot)
  })
  cleanups.push(stopPublished)

  // 1. Probing status.get on the owner's view succeeds without creating any status owner.
  const ownerStatus = await callRuntimeEnvironment(
    userDataPath,
    ownerViewEnv,
    'status.get',
    undefined,
    10_000
  )
  expect(ownerStatus).toMatchObject({ ok: true })
  expect(getOwnedRuntimeEnvironmentStatusOwner(ownerViewEnv)).toBeUndefined()
  expect(getRuntimeEnvironmentStatusSnapshots().some((s) => s.environmentId === ownerViewEnv)).toBe(
    false
  )
  expect(publishedSnapshots.some((s) => s.environmentId === ownerViewEnv)).toBe(false)

  // 2. Support-routed RPCs and session.tabs.subscribe on the owner's view still work and still
  //    never create a status owner.
  const listed = await callRuntimeEnvironment(
    userDataPath,
    ownerViewEnv,
    'session.tabs.list',
    { worktree: `id:${ownerViewKey}` },
    10_000
  )
  expect(listed, JSON.stringify(listed)).toMatchObject({
    ok: true,
    result: { worktree: ownerViewKey }
  })

  const streamFrames: RuntimeRpcResponse<unknown>[] = []
  const sub = await subscribeRuntimeEnvironment(
    userDataPath,
    ownerViewEnv,
    'session.tabs.subscribe',
    { worktree: `id:${ownerViewKey}` },
    10_000,
    {
      onEvent: (event) => {
        if (event.type === 'response') {
          streamFrames.push(event.response)
        }
      },
      onClose: () => {}
    }
  )
  await vi.waitFor(() => {
    expect(streamFrames.some((frame) => frame.ok)).toBe(true)
  })
  sub.close()

  // 3. Viewing another teammate's workspace on the shared host also creates no status owner.
  const otherStatus = await callRuntimeEnvironment(
    userDataPath,
    otherViewEnv,
    'status.get',
    undefined,
    10_000
  )
  expect(otherStatus).toMatchObject({ ok: true })
  expect(getOwnedRuntimeEnvironmentStatusOwner(ownerViewEnv)).toBeUndefined()
  expect(getOwnedRuntimeEnvironmentStatusOwner(otherViewEnv)).toBeUndefined()
  expect(
    getRuntimeEnvironmentStatusSnapshots().some(
      (s) => s.environmentId === ownerViewEnv || s.environmentId === otherViewEnv
    )
  ).toBe(false)
  expect(
    publishedSnapshots.some(
      (s) => s.environmentId === ownerViewEnv || s.environmentId === otherViewEnv
    )
  ).toBe(false)

  // 4. Directly asking the registry for a status owner on a teammate-view id is refused.
  await expect(getRuntimeEnvironmentStatusOwner(userDataPath, ownerViewEnv)).rejects.toThrow(
    /Teammate view environment cannot own a host status owner/
  )

  // 5. Stopping the share closes its teammate-view connections too.
  hosts.stop()
  expect(getRemoteRuntimeSharedControlDiagnostics(ownerViewEnv)).toBeNull()
  expect(getRemoteRuntimeSharedControlDiagnostics(otherViewEnv)).toBeNull()
}, 25_000)
