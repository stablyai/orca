// Removing a paired machine drops what it said of its WSL hosts: which it listed idle, and which
// runtime each answered with. A machine paired again under the same id starts clean, and another
// machine's hosts keep theirs.
import { beforeEach, expect, it, vi } from 'vitest'
import type { RelayedWslHostView } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  toRelayedWslHostEnvironmentId,
  type RelayedWslHostTarget
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

const closed = vi.hoisted((): string[] => [])

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, ipcMain: { handle: vi.fn() } }))
vi.mock('./relayed-wsl-host-connection', () => ({
  closeRelayedWslHostConnection: (id: string) => closed.push(id)
}))
vi.mock('../../../runtime/client/navigation/desktop-chat-creation-history', () => ({
  desktopChatCreationHistory: () => ({ removeEnvironment: async () => {} })
}))
vi.mock('../../../media/preview-grant-registry', () => ({ revokeRemoteFilePreviewGrants: vi.fn() }))
vi.mock('../../../browser/routing/partitions/browser-route-partition-storage-runtime', () => ({
  clearBrowserRoutePartitionStorageForEnvironment: vi.fn()
}))
vi.mock('../../../browser/routing/partitions/browser-route-partition-storage-retirement', () => ({
  retireBrowserRoutePartitionStorageForEnvironment: async () => {}
}))
vi.mock('../connections/runtime-environment-capability-evidence', () => ({
  clearRuntimeEnvironmentCapabilityEvidence: vi.fn()
}))
vi.mock('../connectivity/runtime-environment-manual-disconnect', () => ({
  clearRuntimeEnvironmentManualDisconnect: vi.fn()
}))
vi.mock('../../../ports/paired-forwards/paired-port-forwards', () => ({
  forgetPairedPortForwards: async () => {},
  pairedPortForwardEnvironmentIds: () => []
}))
vi.mock('../../../runtime/terminal/surface/saved-partition-layout-cache', () => ({
  forgetSavedPartitionLayout: vi.fn()
}))
vi.mock('../../../remote-layout-snapshot/remote-layout-snapshot-recorder', () => ({
  forgetRemoteLayoutSnapshot: vi.fn()
}))

import { retireRemovedRuntimeEnvironment } from '../catalog/runtime-environment-removal-cleanup'
import {
  clearRelayedWslHostIdleMarksForTests,
  isRelayedWslHostListedIdle,
  noteRelayedWslHostsListed
} from './relayed-wsl-host-idle-marks'
import {
  clearRelayedWslHostRuntimeIdsForTests,
  noteRelayedWslHostAnswer,
  relayedWslHostRuntimeId
} from './relayed-wsl-host-runtime-ids'

const host = (pairedEnvironmentId: string): RelayedWslHostTarget => ({
  pairedEnvironmentId,
  hostEnvironmentId: 'wsl:Ubuntu'
})
const asleep = (pairedEnvironmentId: string): RelayedWslHostView => ({
  environmentId: toRelayedWslHostEnvironmentId(host(pairedEnvironmentId)),
  pairedEnvironmentId,
  pairedName: pairedEnvironmentId,
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready',
  idle: true
})

beforeEach(() => {
  closed.length = 0
  clearRelayedWslHostIdleMarksForTests()
  clearRelayedWslHostRuntimeIdsForTests()
})

it('forgets a removed machine’s idle marks and host runtimes, and closes its relayed socket', async () => {
  for (const machine of ['windows', 'laptop']) {
    noteRelayedWslHostsListed(machine, [asleep(machine)])
    noteRelayedWslHostAnswer(host(machine), 'machine-runtime', 'status.get', {
      id: '1',
      ok: true,
      result: { runtimeId: `${machine}-wsl-runtime` },
      _meta: { runtimeId: `${machine}-wsl-runtime` }
    })
  }

  await retireRemovedRuntimeEnvironment('windows', () => {}, {
    removeWorkspaceSessionHost: () => {},
    setHostRepoCatalogSnapshot: () => {},
    getRemoteLayoutSnapshotWorkspace: () => undefined,
    setRemoteLayoutSnapshotWorkspace: () => {},
    setRemoteLayoutSnapshot: () => {}
  })

  expect(closed).toEqual(['windows'])
  expect(isRelayedWslHostListedIdle(host('windows'))).toBe(false)
  expect(relayedWslHostRuntimeId(host('windows'))).toBeUndefined()
  expect(isRelayedWslHostListedIdle(host('laptop'))).toBe(true)
  expect(relayedWslHostRuntimeId(host('laptop'))).toBe('laptop-wsl-runtime')
})
