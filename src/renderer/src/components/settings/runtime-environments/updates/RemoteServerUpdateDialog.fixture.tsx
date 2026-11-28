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

const automaticEntry = (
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

// One row per host fact a check can report, plus an unchecked row; badges state parity.
const hostReportEntries: RemoteServerUpdateEntry[] = [
  automaticEntry('unchecked-older', {}),
  automaticEntry('offered', {
    phase: 'available',
    targetVersion: '1.4.281-rc.12',
    hostReport: { kind: 'offer', state: 'available', version: '1.4.281-rc.12' }
  }),
  automaticEntry('downloaded', {
    phase: 'available',
    targetVersion: '1.4.281-rc.12',
    hostReport: { kind: 'offer', state: 'downloaded', version: '1.4.281-rc.12' }
  }),
  automaticEntry('held-at-parity', {
    currentVersion: '1.4.281-rc.12',
    hostReport: { kind: 'held', version: '1.4.281-rc.13', availableAt: '2026-12-02T12:00:00.000Z' }
  }),
  automaticEntry('not-offered', {
    hostReport: { kind: 'none', channel: 'rc', coversClient: true }
  }),
  automaticEntry('current', {
    phase: 'current',
    currentVersion: '1.4.281-rc.12',
    hostReport: { kind: 'none', channel: 'rc', coversClient: true }
  }),
  automaticEntry('team-managed', {
    hostReport: { kind: 'refused', message: 'Your team manages Orca updates.' }
  }),
  {
    ...manual('appimage-repackage', {
      installMode: 'interactive',
      automatic: false,
      reason: 'manual-service-update-required'
    }),
    phase: 'unverified',
    currentVersion: '1.4.281-rc.12',
    targetVersion: null,
    clientVersion: '1.4.281-rc.12'
  }
]

export const hostReports = defineFixture({
  width: 640,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(hostReportEntries.map((entry) => [entry.environmentId, entry])),
    refreshRemoteServerUpdates: async () => {}
  },
  render: () => <RemoteServerUpdateDialog />
})

// The main window's minimum width.
export const hostReportsNarrow = defineFixture({ ...hostReports, width: 600 })

// Every resting badge together; long prerelease versions stress the version line.
const badgeStateEntries: RemoteServerUpdateEntry[] = [
  automaticEntry('older-unchecked', { currentVersion: '1.4.279-rc.11.perf' }),
  automaticEntry('matches-unchecked', { currentVersion: '1.4.281-rc.12' }),
  automaticEntry('newer-unchecked', { currentVersion: '1.4.282-rc.3' }),
  automaticEntry('up-to-date', {
    phase: 'current',
    currentVersion: '1.4.281-rc.12',
    hostReport: { kind: 'none', channel: 'rc', coversClient: true }
  }),
  automaticEntry('version-unknown', { currentVersion: null }),
  {
    ...manual('manual-older', {
      installMode: 'interactive',
      automatic: false,
      reason: 'manual-service-update-required'
    }),
    clientVersion: '1.4.281-rc.12'
  },
  automaticEntry('offline', { phase: 'offline', currentVersion: null, error: null })
]

export const badgeStates = defineFixture({
  width: 640,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(badgeStateEntries.map((entry) => [entry.environmentId, entry])),
    refreshRemoteServerUpdates: async () => {}
  },
  render: () => <RemoteServerUpdateDialog />
})

export const badgeStatesNarrow = defineFixture({ ...badgeStates, width: 600 })

// The longer second lines a check can report.
const detailLineEntries: RemoteServerUpdateEntry[] = [
  automaticEntry('held', {
    currentVersion: '1.4.281-rc.12',
    hostReport: {
      kind: 'held',
      version: '1.4.282-rc.1.perf',
      availableAt: '2026-12-02T12:00:00.000Z'
    }
  }),
  automaticEntry('old-macos', {
    currentVersion: '1.4.281-rc.12',
    hostReport: { kind: 'unsupported-system', version: '1.4.282', minimumMacosVersion: '13' }
  }),
  automaticEntry('stable-check', {
    currentVersion: '1.4.281-rc.12',
    hostReport: { kind: 'none', channel: 'stable', coversClient: false }
  }),
  automaticEntry('rc-check', {
    currentVersion: '1.4.282-rc.3',
    hostReport: { kind: 'none', channel: 'rc', coversClient: true }
  }),
  automaticEntry('perf-check', {
    currentVersion: '1.4.281-rc.12',
    hostReport: { kind: 'none', channel: 'perf', coversClient: false }
  }),
  automaticEntry('not-run', { hostReport: { kind: 'not-run' } })
]

export const detailLinesNarrow = defineFixture({
  width: 600,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(detailLineEntries.map((entry) => [entry.environmentId, entry])),
    refreshRemoteServerUpdates: async () => {}
  },
  render: () => <RemoteServerUpdateDialog />
})
