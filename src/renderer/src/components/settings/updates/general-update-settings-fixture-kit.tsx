import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import type { ReleaseBuild } from '../../../../../shared/updater/release-channel'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { GeneralSupportStarAction } from '../general/GeneralSupportSection'
import { GeneralUpdateSettingsSection } from './GeneralUpdateSettingsSection'

/** Shared setup for the About card fixtures: made-up versions, builds and servers. */
export const VERSION = '1.4.276'
export const NEXT = '1.4.281'
export const DEV_VERSION = '1.4.276-adhoc.20261125223543'
/**
 * Frame widths whose About card matches the real app (the frame adds 96px around the card):
 * a 720px card at a 1120px window (the column caps at 784px), and the narrowest 256px card at
 * the 600px minimum window beside the 280px settings sidebar.
 */
export const WIDE = 816
export const NARROW = 352

export const BUILDS: ReleaseBuild[] = [
  ['20261125223543', 'main'],
  ['20261125191204', 'fix/scroll-jank'],
  ['20261124220917', 'feat/split-tabs']
].map(([stamp, name]) => ({
  tag: `v1.4.276-adhoc.${stamp}`,
  version: `1.4.276-adhoc.${stamp}`,
  channel: 'adhoc',
  name: `1.4.276 · ${name}`,
  publishedAt: null,
  releaseUrl: 'https://example.test/release',
  installerUrl: null
}))

export function server(
  environmentId: string,
  name: string,
  phase: RemoteServerUpdateEntry['phase'],
  currentVersion: string,
  extra: Partial<RemoteServerUpdateEntry> = {}
): RemoteServerUpdateEntry {
  return {
    environmentId,
    name,
    phase,
    currentVersion,
    targetVersion: phase === 'available' ? NEXT : null,
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: null,
    ...extra
  }
}

export const SERVERS = new Map(
  [
    server('env-1', 'build-box', 'available', '1.4.270', {
      liveTabCount: 2,
      liveLeafCount: 3
    }),
    server('env-2', 'gpu-west', 'available', '1.4.268'),
    server('env-3', 'studio-mini', 'manual', '1.4.259'),
    server('env-4', 'lab-runner', 'offline', '1.4.262')
  ].map((entry) => [entry.environmentId, entry])
)

export function stubApi(version = VERSION): void {
  Reflect.set(window.api, 'updater', {
    ...window.api.updater,
    getVersion: async () => version,
    listBuilds: async () => ({ ok: true, channel: 'adhoc', builds: BUILDS }),
    check: async () => {},
    download: async () => {},
    quitAndInstall: async () => {}
  })
  Reflect.set(window.api, 'gh', {
    ...window.api.gh,
    checkOrcaStarred: async () => false
  })
}

export function about(
  updateStatus: UpdateStatus,
  options: Partial<ComponentFixture> = {}
): ComponentFixture {
  return defineFixture({
    width: WIDE,
    setup: () => stubApi(),
    store: {
      settings: getDefaultSettings('/home/fixture'),
      updateStatus,
      remoteServerUpdates: SERVERS,
      // Opening the list re-checks; fixtures have no paired runtimes, so keep the seeded rows.
      refreshRemoteServerUpdates: async () => ({ revision: 0 })
    },
    render: () => (
      <div className="settings-view-shell bg-background p-8 text-foreground">
        <GeneralUpdateSettingsSection headerAction={<GeneralSupportStarAction />} />
      </div>
    ),
    ...options
  })
}

export const narrow = (fixture: ComponentFixture): ComponentFixture => ({
  ...fixture,
  width: NARROW
})
