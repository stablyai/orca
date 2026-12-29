import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsSection } from '../section-layout/SettingsSection'
import { RuntimeServersPageProvider, useRuntimeServersPage } from './runtime-servers-page-context'
import { RuntimeAddServerDialog } from './pairing/runtime-add-server-dialog'
import { RuntimeServerListHeader } from './server-rows/runtime-server-list-header'
import { RuntimeServerList } from './server-rows/runtime-server-list'
import { RuntimeShareComputerSection } from './pairing/runtime-share-computer-section'
import { RuntimeDefaultHostFallback } from './catalog/runtime-default-host-fallback'
import { LOCAL_RUNTIME_VALUE, NO_RUNTIME_VALUE } from './catalog/runtime-environment-selection'
import type { ManagedServerCatalog } from './managed-servers/use-managed-server-catalog'
import type { RuntimeHostDetails } from './catalog/runtime-environment-host-details'
import { RuntimeServerRow } from './server-rows/runtime-server-row'
import type { ManagedServerLifecycle } from './managed-servers/use-managed-server-lifecycle'
import { formatSshUserDisconnectedMessage } from '#shared/remote-runtime/ssh/ssh-user-disconnect-message'

const LONG_NAME = 'shared-build-server-for-the-integration-test-farm-west-rack-07'

function environment(id: string, name: string, address: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [{ id: `${id}-ws`, kind: 'websocket', label: 'WebSocket', endpoint: address }],
    preferredEndpointId: `${id}-ws`
  }
}

const servers = [
  environment('dev-box', 'dev-box', 'ws://192.0.2.12:6768'),
  environment('gpu-runner', 'gpu-runner', 'ws://192.0.2.13:6768'),
  environment('home-desktop', 'home-desktop', 'ws://192.0.2.14:6768')
]

function update(
  server: PublicKnownRuntimeEnvironment,
  phase: RemoteServerUpdateEntry['phase']
): RemoteServerUpdateEntry {
  return {
    environmentId: server.id,
    name: server.name,
    phase,
    currentVersion: '1.8.0',
    targetVersion: '1.9.0',
    progress: phase === 'downloading' ? 0.4 : null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: null
  }
}

function updates(
  list: PublicKnownRuntimeEnvironment[],
  phases: RemoteServerUpdateEntry['phase'][]
): Map<string, RemoteServerUpdateEntry> {
  return new Map(list.map((server, index) => [server.id, update(server, phases[index])]))
}

const managedCatalog: ManagedServerCatalog = {
  api: undefined,
  targets: [],
  emptyTargets: [],
  pending: [],
  loadFailed: false,
  resumingId: null,
  reload: async () => {},
  resume: async () => {}
}

const connected: RuntimeHostDetails = {
  status: 'ready',
  runtimeStatus: null,
  compatibility: { kind: 'ok', clientProtocolVersion: 1, serverProtocolVersion: 1 },
  error: null
}

function stubActiveLinks(count: number | null): () => void {
  return () => {
    let activeCount = count
    window.api.mobile.onDevicesChanged = (callback) => {
      const listener = (event: Event): void => {
        if (
          event instanceof CustomEvent &&
          (typeof event.detail === 'number' || event.detail === null)
        ) {
          activeCount = event.detail
          callback()
        }
      }
      window.addEventListener('fixture-runtime-grants-change', listener)
      return () => window.removeEventListener('fixture-runtime-grants-change', listener)
    }
    window.api.mobile.listRuntimeAccessGrants = async () => {
      if (activeCount === null) {
        throw new Error('Fixture grant count unavailable')
      }
      return {
        grants: Array.from({ length: activeCount }, (_, index) => ({
          deviceId: `device-${index}`,
          name: `Device ${index + 1}`,
          createdAt: 1,
          lastSeenAt: null
        }))
      }
    }
  }
}

const NO_DETAILS: Record<string, RuntimeHostDetails> = {}

function Section({
  environments,
  remoteServerUpdates,
  running = false,
  web = false,
  details = NO_DETAILS,
  activeId = null
}: {
  environments: PublicKnownRuntimeEnvironment[]
  remoteServerUpdates: Map<string, RemoteServerUpdateEntry>
  running?: boolean
  web?: boolean
  details?: Record<string, RuntimeHostDetails>
  activeId?: string | null
}): React.JSX.Element {
  const { dialog, setDialog, restoreAddFocus } = useRuntimeServersPage()
  return (
    <SettingsSection
      id="servers"
      forceVisible
      title="Remote Orca servers"
      description={web ? 'Connect to a saved Orca server.' : 'Work on another machine from here.'}
      fullWidthDescriptionOnNarrow
    >
      <div className="space-y-6">
        {web ? null : <RuntimeShareComputerSection />}
        <div className="space-y-2">
          <RuntimeServerListHeader />
          <RuntimeServerList
            environments={environments}
            detailsByEnvironmentId={Object.fromEntries(
              environments.map((server) => [server.id, details[server.id] ?? connected])
            )}
            activeRuntimeEnvironmentId={activeId}
            remoteServerUpdates={remoteServerUpdates}
            remoteServerUpdatesRunning={running}
            connectingIds={new Set()}
            switchingValue={null}
            disconnectingId={null}
            removingId={null}
            isBusy={false}
            managedCatalog={managedCatalog}
            onConnect={() => {}}
            onDisconnect={() => {}}
            onRemove={() => {}}
            onMakeDefault={() => {}}
            onMakeLocalDefault={web ? undefined : () => {}}
            onCheckForUpdates={() => {}}
            onRecheck={() => {}}
            rechecking={false}
            onChanged={() => {}}
          />
          <RuntimeDefaultHostFallback
            allowLocalRuntime={!web}
            activeValue={activeId ?? (web ? NO_RUNTIME_VALUE : LOCAL_RUNTIME_VALUE)}
            environments={environments}
            isBusy={false}
            onUseThisComputer={() => {}}
          />
        </div>
        <RuntimeAddServerDialog
          open={dialog === 'add'}
          name=""
          accessLink=""
          busy={false}
          failure={null}
          onNameChange={() => {}}
          onAccessLinkChange={() => {}}
          onSubmit={() => {}}
          onClose={() => setDialog(null)}
          onCloseAutoFocus={restoreAddFocus}
        />
      </div>
    </SettingsSection>
  )
}

function revokedStatus(environmentId: string): RuntimeEnvironmentStatus {
  return {
    status: null,
    checkedAt: 1,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status: null,
      verification: 'blocked',
      blockedReason: 'access-revoked',
      transport: 'ready'
    }
  }
}

function sectionFixture({
  environments = servers,
  phases = ['available', 'available', 'current'],
  running = false,
  links = 0,
  width = 720,
  web = false,
  clientVersion,
  details,
  activeId = null,
  revokedIds = [],
  savedOnly = [],
  machineName = 'work-laptop'
}: {
  environments?: PublicKnownRuntimeEnvironment[]
  phases?: RemoteServerUpdateEntry['phase'][]
  running?: boolean
  links?: number | null
  width?: number
  web?: boolean
  clientVersion?: string
  details?: Record<string, RuntimeHostDetails>
  activeId?: string | null
  revokedIds?: string[]
  /** Saved hosts the list filters out, such as a WSL default. */
  savedOnly?: PublicKnownRuntimeEnvironment[]
  machineName?: string
}): ReturnType<typeof defineFixture> {
  const remoteServerUpdates = updates(environments, phases)
  if (clientVersion) {
    for (const entry of remoteServerUpdates.values()) {
      entry.clientVersion = clientVersion
    }
  }
  return defineFixture({
    width,
    store: {
      remoteServerUpdates,
      remoteServerUpdatesRunning: running,
      runtimeEnvironments: [...environments, ...savedOnly],
      runtimeEnvironmentCatalogHydrated: true,
      runtimeStatusByEnvironmentId: new Map(revokedIds.map((id) => [id, revokedStatus(id)])),
      settings: { ...getDefaultSettings('/tmp'), machineName }
    },
    setup: stubActiveLinks(links),
    render: () => (
      <RuntimeServersPageProvider>
        <Section
          environments={environments}
          remoteServerUpdates={remoteServerUpdates}
          running={running}
          web={web}
          details={details}
          activeId={activeId}
        />
      </RuntimeServersPageProvider>
    )
  })
}

const disconnectedDetails: RuntimeHostDetails = {
  status: 'error',
  runtimeStatus: null,
  compatibility: null,
  error: null
}
const unreachableDetails: RuntimeHostDetails = {
  ...disconnectedDetails,
  error: 'connect ECONNREFUSED 192.0.2.13:6768'
}
const wslDefault: PublicKnownRuntimeEnvironment = {
  ...environment('wsl-ubuntu', 'Ubuntu (WSL)', 'ws://192.0.2.16:6768'),
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
}
const LONG_COMPUTER_NAME = 'design-review-workstation-with-a-very-long-computer-name'

export const twoUpdates = sectionFixture({})
export const shared = sectionFixture({ links: 1 })
export const twoActiveLinks = sectionFixture({ links: 2 })
export const unknownLinks = sectionFixture({ links: null })
export const updating = sectionFixture({
  phases: ['downloading', 'queued', 'current'],
  running: true
})
export const oneUpdate = sectionFixture({ phases: ['available', 'current', 'current'] })
export const failedUpdate = sectionFixture({ phases: ['failed', 'current', 'current'] })
export const noUpdates = sectionFixture({ phases: ['current', 'current', 'current'] })
export const noServers = sectionFixture({ environments: [] })
export const disconnected = sectionFixture({
  phases: ['current', 'current', 'current'],
  details: { 'gpu-runner': disconnectedDetails }
})
export const unreachable = sectionFixture({
  phases: ['current', 'current', 'current'],
  details: { 'gpu-runner': unreachableDetails }
})
export const repair = sectionFixture({ revokedIds: ['home-desktop'] })
export const defaultServer = sectionFixture({ activeId: 'dev-box' })
export const unlistedDefault = sectionFixture({ activeId: wslDefault.id, savedOnly: [wslDefault] })
export const missingDefault = sectionFixture({ activeId: 'retired-server' })
export const longComputerName = sectionFixture({ machineName: LONG_COMPUTER_NAME, links: 1 })
const longNameServers = [
  environment('long', LONG_NAME, 'ws://192.0.2.15:6768'),
  ...servers.slice(1)
]
export const longServerName = sectionFixture({ environments: longNameServers })
const manyServers = [
  ...servers,
  ...Array.from({ length: 9 }, (_, index) => {
    const name = `test-runner-${index + 1}`
    return environment(name, name, `ws://192.0.2.${index + 20}:6768`)
  })
]
const longListOptions = {
  environments: manyServers,
  phases: manyServers.map((_, index) => (index < 2 ? 'available' : 'current'))
} satisfies Parameters<typeof sectionFixture>[0]
export const longServerList = sectionFixture(longListOptions)
// The 600px window has a 280px sidebar, 64px of gutters and up to 12px for the scrollbar.
// The fixture frame adds 32px of padding around the resulting 244px settings column.
const settingsMinimumWidth = 276
const settings248Width = 280
export const ownerAt248 = sectionFixture({ width: settings248Width })
export const sharedAt248 = sectionFixture({ width: settings248Width, links: 1 })
export const noServersAt248 = sectionFixture({ width: settings248Width, environments: [] })
export const noUpdatesAt248 = sectionFixture({
  width: settings248Width,
  phases: ['current', 'current', 'current']
})
export const disconnectedAt248 = sectionFixture({
  width: settings248Width,
  phases: ['current', 'current', 'current'],
  details: { 'gpu-runner': disconnectedDetails }
})
export const repairAt248 = sectionFixture({ width: settings248Width, revokedIds: ['home-desktop'] })
export const updatingAt248 = sectionFixture({
  width: settings248Width,
  phases: ['downloading', 'queued', 'current'],
  running: true
})
export const longComputerNameAt248 = sectionFixture({
  width: settings248Width,
  machineName: LONG_COMPUTER_NAME,
  links: 1
})
export const settingsMinimum = sectionFixture({ width: settingsMinimumWidth, links: 2 })
export const minimumNotShared = sectionFixture({ width: settingsMinimumWidth })
export const minimumLongServerList = sectionFixture({
  ...longListOptions,
  width: settingsMinimumWidth
})
export const minimumNoServers = sectionFixture({ width: settingsMinimumWidth, environments: [] })
export const minimumRepair = sectionFixture({
  width: settingsMinimumWidth,
  revokedIds: ['home-desktop'],
  details: { 'gpu-runner': disconnectedDetails }
})
export const minimumLongComputerName = sectionFixture({
  width: settingsMinimumWidth,
  machineName: LONG_COMPUTER_NAME,
  environments: longNameServers,
  activeId: 'long'
})
export const minimumUnlistedDefault = sectionFixture({
  width: settingsMinimumWidth,
  activeId: wslDefault.id,
  savedOnly: [wslDefault]
})
export const webSettingsMinimum = sectionFixture({ width: settingsMinimumWidth, web: true })
export const narrowest = sectionFixture({ width: 248, environments: longNameServers })
export const narrow = sectionFixture({ width: 440 })
export const addLabelShort = sectionFixture({ width: 330 })
export const compactVersionSkew = sectionFixture({
  width: 248,
  environments: servers.slice(0, 1),
  phases: ['current'],
  clientVersion: '1.7.0'
})
function openMenu(selector: string): (frame: HTMLElement) => void {
  return (frame) => {
    frame
      .querySelector<HTMLButtonElement>(selector)
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  }
}
export const addServerMenu = defineFixture({
  ...sectionFixture({}),
  interact: openMenu('button[aria-label="Add server"]')
})
export const minimumAddServerMenu = defineFixture({
  ...sectionFixture({ width: settingsMinimumWidth }),
  interact: openMenu('button[aria-label="Add server"]')
})
export const addServerMenuAt248 = defineFixture({
  ...sectionFixture({ width: settings248Width }),
  interact: openMenu('button[aria-label="Add server"]')
})
export const defaultServerMenu = defineFixture({
  ...sectionFixture({ activeId: 'dev-box' }),
  interact: openMenu('button[aria-label="More actions for dev-box"]')
})
export const failedUpdateMenu = defineFixture({
  ...sectionFixture({ phases: ['failed', 'current', 'current'] }),
  interact: openMenu('button[aria-label="More actions for dev-box"]')
})

function seededManagedServer(name: string, error: string): React.JSX.Element {
  const fixtureEnvironment: PublicKnownRuntimeEnvironment = {
    ...environment(name, name, 'ws://127.0.0.1:6768'),
    orcadDeployment: {
      sshTargetId: name,
      sshTargetGeneration: 1,
      localPort: 6768,
      remotePort: 6768
    }
  }
  const lifecycle: ManagedServerLifecycle = {
    status: null,
    statusError: error,
    recovery: null,
    busy: null,
    confirmingStop: false,
    confirmingForget: false,
    confirmingRestore: false,
    confirmingForceUpdate: null,
    setConfirmingForceUpdate: () => {},
    setConfirmingStop: () => {},
    setConfirmingForget: () => {},
    setConfirmingRestore: () => {},
    loadStatus: async () => {},
    run: async () => {}
  }
  return (
    <RuntimeServerRow
      key={name}
      environment={fixtureEnvironment}
      details={{ status: 'error', error, runtimeStatus: null, compatibility: null }}
      managed={lifecycle}
      remoteUpdate={undefined}
      isActive={false}
      remoteServerUpdatesRunning={false}
      connecting={false}
      switching={false}
      disconnecting={false}
      removing={false}
      isBusy={false}
      onDisconnect={() => {}}
      onConnect={(server) =>
        window.dispatchEvent(new CustomEvent('fixture-server-connect', { detail: server.id }))
      }
      onRemove={() => {}}
    />
  )
}

export const managedSshDisconnect = defineFixture({
  width: 720,
  render: () => (
    <div className="divide-y divide-border rounded-lg border border-border bg-card">
      {seededManagedServer('example-ssh', formatSshUserDisconnectedMessage('example-ssh'))}
      {seededManagedServer('example-failed-server', 'The Orca server did not start.')}
    </div>
  )
})
