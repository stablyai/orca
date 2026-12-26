import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import type { ReleaseBuild } from '../../../../../shared/updater/release-channel'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { GeneralSupportStarAction } from '../general/GeneralSupportSection'
import { GeneralUpdateSettingsSection } from './GeneralUpdateSettingsSection'

/** Shared setup for the About card fixtures: made-up versions, builds and servers. */
const VERSION = '1.4.276'
export const NEXT = '1.4.281'
export const DEV_VERSION = '1.4.276-adhoc.20261125223543'
/**
 * Frame widths whose About card matches the real app (the frame adds 96px around the card):
 * a 720px card at a 1120px window (the column caps at 784px), and the narrowest 256px card at
 * the 600px minimum window beside the 280px settings sidebar.
 */
const WIDE = 816
const NARROW = 352

export const CARD_520_FRAME = 616
export const CARD_340_FRAME = 436

export function makeBuilds(
  count: number,
  channel: ReleaseBuild['channel'] = 'adhoc'
): ReleaseBuild[] {
  const base = Date.UTC(2026, 11, 1, 20, 15, 0)
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(base - i * 34 * 60_000)
    const stamp = d.toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const version =
      i === 1 && channel === 'adhoc' ? DEV_VERSION : `1.4.${287 - i}-${channel}.${stamp}`
    return {
      tag: `v${version}`,
      version,
      channel,
      name: `1.4.${287 - i} · ${d.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'UTC'
      })}`,
      publishedAt: d.toISOString(),
      releaseUrl: `https://example.test/release/${i}`,
      installerUrl: null
    }
  })
}

const BUILDS: ReleaseBuild[] = makeBuilds(5)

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

const SERVERS = new Map(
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

export function stubApi(
  version = VERSION,
  builds: ReleaseBuild[] = BUILDS,
  options?: { listError?: string }
): void {
  Reflect.set(window.api, 'updater', {
    ...window.api.updater,
    getVersion: async () => version,
    listBuilds: async (channel: ReleaseBuild['channel']) =>
      options?.listError
        ? { ok: false as const, channel, message: options.listError }
        : { ok: true as const, channel, builds },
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
