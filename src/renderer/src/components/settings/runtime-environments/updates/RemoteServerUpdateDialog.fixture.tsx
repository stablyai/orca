import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RemoteServerUpdateSupport } from '../../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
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

function offline(name: string, error: string): RemoteServerUpdateEntry {
  return {
    ...manual(name, null),
    phase: 'offline',
    currentVersion: null,
    targetVersion: null,
    error
  }
}

const offlineEntries = [
  offline(
    'studio-mac',
    'Could not connect to the remote Orca runtime at ws://100.101.12.7:6768: the host did not answer, so anything running on it is unverifiable. The server may be offline on your tailnet, or its Tailscale Funnel reverted to tailnet-only. Confirm it’s reachable; re-pair only when adding a new device, since already-paired devices reconnect with their saved token.'
  ),
  offline(
    'office-linux',
    'Could not connect to the remote Orca runtime at ws://192.168.1.40:6768: the host did not answer, so anything running on it is unverifiable. If the server is on another network, connect both devices to Tailscale and pair using its Tailscale address (100.x or a *.ts.net name). See https://tailscale.com/download.'
  ),
  offline('build-box', 'Could not connect to the remote Orca runtime.')
]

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
    refreshRemoteServerUpdates: async () => undefined
  },
  render: () => <RemoteServerUpdateDialog />
})

const offlineStore = {
  remoteServerUpdateDialogOpen: true,
  remoteServerUpdates: new Map(
    [...offlineEntries, manual('mac-serve', null)].map((entry) => [entry.environmentId, entry])
  ),
  refreshRemoteServerUpdates: async () => undefined
}

export const offlineServers = defineFixture({
  width: 640,
  store: offlineStore,
  render: () => <RemoteServerUpdateDialog />
})

export const offlineServerDetailsOpen = defineFixture({
  width: 640,
  store: offlineStore,
  render: () => <RemoteServerUpdateDialog />,
  // The dialog portals out of the fixture frame.
  interact: () => {
    document.querySelector<HTMLButtonElement>('[aria-expanded="false"]')?.click()
  }
})

const manyServers = [
  ...entries,
  ...Array.from({ length: 6 }, (_, index): RemoteServerUpdateEntry => {
    const name = `build-box-${index + 1}`
    return { ...manual(name, null), phase: 'available', liveTabCount: 1, liveLeafCount: 1 }
  })
]

export const manyServersWithUpdates = defineFixture({
  width: 640,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(manyServers.map((entry) => [entry.environmentId, entry])),
    refreshRemoteServerUpdates: async () => undefined
  },
  render: () => <RemoteServerUpdateDialog />
})

const independentProgressEntries: RemoteServerUpdateEntry[] = [
  {
    ...manual('homemini', null),
    phase: 'failed',
    currentVersion: '1.4.309',
    targetVersion: null,
    error: '无法连接更新服务器。请几分钟后重试',
    liveTabCount: 4,
    liveLeafCount: 4
  },
  {
    ...manual('instabox', null),
    phase: 'current',
    currentVersion: '1.4.316',
    targetVersion: '1.4.316'
  },
  offline('node2-phx', ''),
  {
    ...manual('officemini', null),
    phase: 'downloading',
    currentVersion: '1.4.313',
    targetVersion: '1.4.324',
    progress: 2,
    liveTabCount: 4,
    liveLeafCount: 4
  }
]

export const independentServerProgress = defineFixture({
  width: 640,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdatesRunning: true,
    remoteServerUpdates: new Map(
      independentProgressEntries.map((entry) => [entry.environmentId, entry])
    ),
    refreshRemoteServerUpdates: async () => undefined
  },
  setup: () => {
    const { settings } = useAppStore.getState()
    if (settings) {
      useAppStore.setState({ settings: { ...settings, uiLanguage: 'zh' } })
    }
  },
  render: () => <RemoteServerUpdateDialog />
})
