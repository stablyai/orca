import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { createEnvironmentFromPairingOffer } from '#shared/remote-runtime/host-catalog/runtime-environments'
import {
  getRuntimeEnvironmentStatusSnapshot,
  retireRuntimeEnvironmentStatusOwner
} from '../connections/runtime-environment-request-connections'
import {
  clearRuntimeEnvironmentManualDisconnect,
  markRuntimeEnvironmentManuallyDisconnected
} from '../connectivity/runtime-environment-manual-disconnect'
import {
  disconnectRuntimeEnvironmentForUser,
  holdLaunchReconnectOptOuts
} from '../../../ssh/application/ssh-host-user-disconnect'
import { RemoteServerLastSeenStore } from '../../workspace-layout/remote-server-last-seen-store'
import { RemoteServerLayoutManager } from '../../workspace-layout/remote-server-layout-client'
import { createRemoteServerLayoutTransport } from '../workspace-layout/remote-server-layout-transport'
import { createSavedRuntimeEnvironmentStatusActivator } from './runtime-environment-status-activation'
import { onRuntimeEnvironmentStatusPublished } from './runtime-environment-status-owner'

const server = createEnvironmentFromPairingOffer({
  id: 'offline',
  name: 'Offline',
  now: 1,
  offer: {
    v: 2,
    endpoint: 'wss://demo.example/runtime',
    publicKeyB64: Buffer.alloc(32).toString('base64'),
    deviceToken: 'fixture'
  }
})

const connecting = { ...server, id: 'connecting' }
const optedOut = {
  ...server,
  id: 'opted-out',
  sshAccess: {
    sshTargetId: 'ssh-1',
    sshTargetGeneration: 1,
    localPort: 1,
    remotePort: 1,
    endpointId: 'tunnel',
    previousPreferredEndpointId: 'direct'
  }
}
let saved = [server, connecting]

vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => saved,
  resolveEnvironment: async (_path: string, id: string) => {
    if (id === connecting.id) {
      // Connect lifts the hold during lookup, before the SSH handshake finishes.
      clearRuntimeEnvironmentManualDisconnect(id)
      return connecting
    }
    return id === optedOut.id ? optedOut : server
  }
}))

it('reports a held server as disconnected without racing a concurrent Connect', async () => {
  const activator = createSavedRuntimeEnvironmentStatusActivator(
    () => 'fixture',
    () => true
  )
  markRuntimeEnvironmentManuallyDisconnected(server.id)
  markRuntimeEnvironmentManuallyDisconnected(connecting.id)
  const published = new Set<string>()
  const unsubscribe = onRuntimeEnvironmentStatusPublished((snapshot) => {
    published.add(snapshot.environmentId)
  })
  try {
    await activator.activate()
    await activator.activate({ onlyNew: true })
    expect(published.has(server.id)).toBe(true)
    expect(published.has(connecting.id)).toBe(false)
    expect(getRuntimeEnvironmentStatusSnapshot(server.id)).toMatchObject({
      retired: true,
      transport: 'disconnected',
      checkedAt: 0
    })
  } finally {
    unsubscribe()
    for (const host of [server, connecting]) {
      clearRuntimeEnvironmentManualDisconnect(host.id)
      retireRuntimeEnvironmentStatusOwner(host.id)
    }
  }
})

it('keeps the saved tabs of a server held at launch until the user disconnects it', async () => {
  saved = [optedOut]
  const profile = mkdtempSync(join(tmpdir(), 'orca-launch-hold-'))
  const lastSeen = new RemoteServerLastSeenStore()
  lastSeen.initialize(profile)
  await lastSeen.ready()
  lastSeen.update(optedOut.id, {
    'repo::/ws': {
      worktreeId: 'repo::/ws',
      groups: [],
      tabs: [],
      editorFiles: [],
      browserTabs: []
    }
  })
  lastSeen.dispose()
  const layouts = new RemoteServerLayoutManager(() => ({ kind: 'all' }))
  const savedServers = () => layouts.partitions.listLastSeenHostIds()
  const kept = [toRuntimeExecutionHostId(optedOut.id)]
  try {
    layouts.partitions.initialize(profile)
    await layouts.partitions.ready()
    layouts.attachTransport(createRemoteServerLayoutTransport(() => profile))
    await holdLaunchReconnectOptOuts(
      [{ id: 'ssh-1', label: 'Box', reconnectOnLaunch: false }],
      profile
    )
    await createSavedRuntimeEnvironmentStatusActivator(
      () => profile,
      () => true
    ).activate()
    expect(getRuntimeEnvironmentStatusSnapshot(optedOut.id)).toMatchObject({ retired: true })
    expect(savedServers()).toEqual(kept)

    // Connect lifts the hold while the launch snapshot is still the latest one.
    clearRuntimeEnvironmentManualDisconnect(optedOut.id)
    layouts.subscribeForWindow({
      environmentId: optedOut.id,
      subscriptionId: 's',
      windowKey: 'main',
      emit: () => {}
    })
    expect(savedServers()).toEqual(kept)

    await disconnectRuntimeEnvironmentForUser(optedOut.id, {
      userDataPath: profile,
      invalidateTransport: retireRuntimeEnvironmentStatusOwner
    })
    expect(savedServers()).toEqual([])
  } finally {
    clearRuntimeEnvironmentManualDisconnect(optedOut.id)
    retireRuntimeEnvironmentStatusOwner(optedOut.id)
    layouts.dispose()
    rmSync(profile, { recursive: true, force: true })
  }
})
