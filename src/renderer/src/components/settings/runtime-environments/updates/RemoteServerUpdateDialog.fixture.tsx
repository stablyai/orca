import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RemoteServerUpdateSupport } from '../../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type {
  RuntimeEnvironmentStatus,
  RuntimeHostBlockedReason
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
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

function automatic(name: string, phase: 'available' | 'failed'): RemoteServerUpdateEntry {
  return {
    ...manual(name, { installMode: 'interactive', automatic: true, reason: 'available' }),
    phase,
    error: phase === 'failed' ? 'Download failed' : null
  }
}

function refused(name: string, blockedReason: RuntimeHostBlockedReason): RuntimeEnvironmentStatus {
  return {
    snapshot: {
      environmentId: name,
      pairingRevision: 1,
      sequence: 2,
      checkedAt: 2,
      status: null,
      verification: 'blocked',
      blockedReason,
      transport: 'disconnected'
    },
    status: null,
    checkedAt: 2
  }
}

const refusedEntries = [
  automatic('example-paired', 'available'),
  automatic('example-revoked', 'failed'),
  automatic('example-replaced', 'available')
]

// Revoked and replaced servers show a muted "Re-pair needed" status and offer no Update or Retry.
export const refusedServers = defineFixture({
  width: 640,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(refusedEntries.map((entry) => [entry.environmentId, entry])),
    runtimeStatusByEnvironmentId: new Map([
      ['example-revoked', refused('example-revoked', 'access-revoked')],
      ['example-replaced', refused('example-replaced', 'server-replaced')]
    ]),
    refreshRemoteServerUpdates: async () => {}
  },
  render: () => <RemoteServerUpdateDialog />
})

function reachable(id: string, appVersion: string): RuntimeEnvironmentStatus {
  const { result } = createCompatibleRuntimeStatusResponse(`${id}-runtime`)
  return { status: { ...result, appVersion }, checkedAt: 2 }
}

const retryableEntries: RemoteServerUpdateEntry[] = [
  {
    ...automatic('example-build', 'failed'),
    currentVersion: '1.4.276',
    targetVersion: '1.4.280',
    runtimeId: 'example-build-runtime',
    error: 'Download failed'
  },
  {
    ...automatic('example-staging', 'available'),
    currentVersion: '1.4.280',
    targetVersion: '1.5.0-rc.1',
    runtimeId: 'example-staging-runtime',
    checkOptions: { includePrerelease: true, includePerfPrerelease: false }
  }
]

// Retryable failed server after a later status refresh: preserves failed badge, reason, and Retry
// while showing the refreshed version alongside an untouched second server.
export const retryableFailedAfterRefresh = defineFixture({
  width: 640,
  store: {
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(retryableEntries.map((entry) => [entry.environmentId, entry])),
    runtimeStatusByEnvironmentId: new Map([
      ['example-build', reachable('example-build', '1.4.276')],
      ['example-staging', reachable('example-staging', '1.4.280')]
    ]),
    refreshRemoteServerUpdates: async () => {}
  },
  render: () => <RemoteServerUpdateDialog />
})
