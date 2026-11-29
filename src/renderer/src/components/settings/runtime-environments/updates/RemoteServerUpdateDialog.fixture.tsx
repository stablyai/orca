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

const automaticSupport: RemoteServerUpdateSupport = {
  installMode: 'interactive',
  automatic: true,
  reason: 'available'
}

const row = (
  name: string,
  overrides: Partial<RemoteServerUpdateEntry>
): RemoteServerUpdateEntry => ({
  ...manual(name, automaticSupport),
  phase: 'unverified',
  targetVersion: null,
  clientVersion: '1.4.281-rc.12',
  hostReport: null,
  ...overrides
})

// Every resting state: parity badges, the server updater's own answers, long prerelease versions.
const parityEntries: RemoteServerUpdateEntry[] = [
  row('older-update', {
    phase: 'available',
    currentVersion: '1.4.279-rc.11.perf',
    targetVersion: '1.4.281-rc.12'
  }),
  row('matches', { currentVersion: '1.4.281-rc.12' }),
  row('matches-checked', { currentVersion: '1.4.281-rc.12', hostReport: { kind: 'no-offer' } }),
  row('held', {
    currentVersion: '1.4.281-rc.12',
    hostReport: {
      kind: 'held',
      version: '1.4.282-rc.1.perf',
      availableAt: '2026-12-02T12:00:00.000Z'
    }
  }),
  row('older-not-offered', { currentVersion: '1.4.279-rc.11', hostReport: { kind: 'no-offer' } }),
  row('newer', { currentVersion: '1.4.282-rc.3' }),
  row('version-unknown', { currentVersion: '0.0.0-dev' }),
  {
    ...manual('manual-older', {
      installMode: 'interactive',
      automatic: false,
      reason: 'manual-service-update-required'
    }),
    clientVersion: '1.4.281-rc.12',
    targetVersion: '1.4.281-rc.12'
  },
  row('offline', { phase: 'offline', currentVersion: null })
]

export const parityStates = defineFixture({
  width: 640,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(parityEntries.map((entry) => [entry.environmentId, entry])),
    refreshRemoteServerUpdates: async () => {}
  },
  render: () => <RemoteServerUpdateDialog />
})
