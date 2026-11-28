import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { GeneralUpdateSettingsSection } from './GeneralUpdateSettingsSection'

function server(
  name: string,
  phase: RemoteServerUpdateEntry['phase'],
  currentVersion: string,
  hostReport: RemoteServerUpdateEntry['hostReport'] = null
): RemoteServerUpdateEntry {
  return {
    environmentId: name,
    name,
    phase,
    currentVersion,
    targetVersion: '1.4.281-rc.12',
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: null,
    clientVersion: '1.4.281-rc.12',
    hostReport
  }
}

const servers = [
  server('current', 'current', '1.4.281-rc.12'),
  server('repackage', 'unverified', '1.4.281-rc.12'),
  server('held', 'unverified', '1.4.279-rc.11', {
    kind: 'held',
    version: '1.4.281-rc.12',
    availableAt: '2026-12-02T12:00:00.000Z'
  }),
  server('offered', 'available', '1.4.279-rc.11', {
    kind: 'offer',
    state: 'available',
    version: '1.4.281-rc.12'
  }),
  server('newer', 'unverified', '1.4.282-rc.3'),
  server('offline', 'offline', '1.4.281-rc.12')
]

// An AppImage-marked copy with no $APPIMAGE; paired servers show the new summary counts.
export const appImageNotReplaceable = defineFixture({
  width: 640,
  store: {
    settings: getDefaultSettings('/home/fixture'),
    updateStatus: {
      state: 'available',
      version: '1.4.281-rc.12',
      changelog: null,
      externallyManaged: true,
      externallyManagedReason: 'appimage-not-replaceable'
    },
    remoteServerUpdates: new Map(servers.map((entry) => [entry.environmentId, entry]))
  },
  render: () => <GeneralUpdateSettingsSection />
})

export const appImageNotReplaceableNarrow = defineFixture({ ...appImageNotReplaceable, width: 480 })
