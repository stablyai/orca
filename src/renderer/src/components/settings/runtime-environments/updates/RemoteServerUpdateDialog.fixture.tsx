import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RemoteServerUpdateSupport } from '../../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { RemoteServerUpdateDialog } from './RemoteServerUpdateDialog'

function manual(name: string, support: RemoteServerUpdateSupport | null): RemoteServerUpdateEntry {
  return {
    environmentId: name,
    name,
    phase: 'manual',
    currentVersion: '1.4.274',
    targetVersion: '1.4.280',
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support,
    error: null
  }
}

const entries = [
  manual('linux-orcad', {
    installMode: 'unsupported-headless-serve',
    automatic: false,
    reason: 'updater-unavailable'
  }),
  manual('mac-serve', {
    installMode: 'unsupported-headless-serve',
    automatic: false,
    reason: 'manual-service-update-required'
  }),
  manual('deb-desktop', {
    installMode: 'interactive',
    automatic: false,
    reason: 'manual-service-update-required'
  }),
  manual('dev-checkout', {
    installMode: 'interactive',
    automatic: false,
    reason: 'unpackaged-build'
  }),
  manual('old-server', null)
]

export const manualUpdateReasons = defineFixture({
  width: 640,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(entries.map((entry) => [entry.environmentId, entry])),
    // Opening the dialog refreshes against real servers; keep the fixture's entries.
    refreshRemoteServerUpdates: async () => {}
  },
  render: () => <RemoteServerUpdateDialog />
})

function offline(name: string, error: string): RemoteServerUpdateEntry {
  return {
    ...manual(name, null),
    phase: 'offline',
    currentVersion: null,
    targetVersion: null,
    error
  }
}

// Synthetic connection errors shaped like real ones, including the appended network hint.
const offlineEntries = [
  offline(
    'lab-runner',
    'Could not connect to the remote Orca runtime at ws://100.88.12.4:6768/ws. The server may be offline on your tailnet, or its Tailscale Funnel reverted to tailnet-only. Confirm it’s reachable; re-pair only when adding a new device, since already-paired devices reconnect with their saved token.'
  ),
  offline(
    'build-box',
    'Timed out while connecting to the remote Orca runtime at ws://192.0.2.10:6768/ws. If the server is on another network, connect both devices to Tailscale and pair using its Tailscale address (100.x or a *.ts.net name). See https://tailscale.com/download.'
  ),
  { ...manual('mac-serve', null), phase: 'current' as const, targetVersion: '1.4.274' }
]

export const offlineServers = defineFixture({
  width: 640,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(offlineEntries.map((entry) => [entry.environmentId, entry])),
    refreshRemoteServerUpdates: async () => {}
  },
  render: () => <RemoteServerUpdateDialog />
})
