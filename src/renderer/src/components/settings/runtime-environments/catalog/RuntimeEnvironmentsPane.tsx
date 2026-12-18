import { useEffect, useRef } from 'react'
import { useRuntimeEnvironmentConfirmations } from './use-runtime-environment-confirmations'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRemoteServerUpdates } from '@/runtime/hosts/updates/use-remote-server-updates'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { EphemeralVmRuntimesSection } from '../../virtual-machines/runtimes/EphemeralVmRuntimesSection'
import {
  getRuntimeEnvironmentsSearchEntry,
  getWebRuntimeEnvironmentsSearchEntry
} from './runtime-environments-search'
import { RuntimeAddServerDialog } from '../pairing/runtime-add-server-dialog'
import { RuntimeDefaultHostFallback } from './runtime-default-host-fallback'
import { RuntimeInstallServerDialog } from '../managed-servers/runtime-install-server-dialog'
import { RuntimeServerList, type RuntimeServerListProps } from '../server-rows/runtime-server-list'
import { ConnectionsMap } from '../connections-map/ConnectionsMap'
import { ServersViewToggle } from '../connections-map/ServersViewToggle'
import { useServersViewMode } from '../connections-map/use-servers-view-mode'
import { RuntimeServerListHeader } from '../server-rows/runtime-server-list-header'
import { RuntimeShareComputerSection } from '../pairing/runtime-share-computer-section'
import { CloudWebSessionsSection } from '../pairing/cloud-web-sessions-section'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import { useRuntimeServersPage } from '../runtime-servers-page-context'
import { openRemoteServerUpdateDialog } from '../updates/RemoteServerUpdateDialog'
import { WslHostsSection } from '../../wsl/hosts/WslHostsSection'
import { useManagedServerCatalog } from '../managed-servers/use-managed-server-catalog'
import { useRuntimeEnvironmentCatalog } from './use-runtime-environment-catalog'
import { useRuntimeEnvironmentConnectionActions } from './use-runtime-environment-connection-actions'
import { useRuntimeEnvironmentMutationActions } from './use-runtime-environment-mutation-actions'
import { LOCAL_RUNTIME_VALUE, NO_RUNTIME_VALUE } from './runtime-environment-selection'
import { appStoreActions } from '@/store/actions'

type RuntimeEnvironmentsPaneProps = {
  settings: GlobalSettings
  setActiveRuntimeEnvironmentPreference: (environmentId: string | null) => Promise<boolean>
  canGeneratePairingUrl?: boolean
  allowLocalRuntime?: boolean
  addServerIntentSignal?: number
  /** Present on the desktop: the host whose Topo Cloud web sessions the switch controls. */
  cloudWebSessions?: {
    hostScope: SettingsHostScope
    updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  }
}

export function RuntimeEnvironmentsPane({
  settings,
  setActiveRuntimeEnvironmentPreference,
  canGeneratePairingUrl = true,
  allowLocalRuntime = true,
  addServerIntentSignal,
  cloudWebSessions
}: RuntimeEnvironmentsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const { dialog, setDialog, restoreAddFocus, addButtonRef } = useRuntimeServersPage()
  const remoteServerUpdates = useRemoteServerUpdates()
  const remoteServerUpdatesRunning = useAppStoreKey('remoteServerUpdatesRunning')
  const refreshRemoteServerUpdates = appStoreActions.refreshRemoteServerUpdates
  const consumedAddServerIntentSignalRef = useRef(0)
  const [viewMode, setViewMode] = useServersViewMode()
  const {
    environments,
    isLoading,
    detailsByEnvironmentId,
    setDetailsByEnvironmentId,
    mountedRef,
    loadEnvironments
  } = useRuntimeEnvironmentCatalog()
  const managedCatalog = useManagedServerCatalog(environments, () => void loadEnvironments())

  const getEnvironmentLabel = (value: string): string => {
    if (value === LOCAL_RUNTIME_VALUE) {
      return t('auto.components.settings.serverList.thisComputer', 'This computer')
    }
    if (value === NO_RUNTIME_VALUE) {
      return t('auto.components.settings.RuntimeEnvironmentsPane.b07070ed3c', 'No server connected')
    }
    // The default may be WSL, which this listed-server subset omits.
    return (
      useAppStore.getState().runtimeEnvironments.find((environment) => environment.id === value)
        ?.name ?? 'remote server'
    )
  }
  const connections = useRuntimeEnvironmentConnectionActions({
    allowLocalRuntime,
    mountedRef,
    setDetailsByEnvironmentId,
    setActiveRuntimeEnvironmentPreference,
    getEnvironmentLabel
  })
  const {
    connectingId,
    switchingValue,
    disconnectingId,
    connectEnvironment,
    disconnectEnvironment
  } = connections
  const mutations = useRuntimeEnvironmentMutationActions({
    settings,
    allowLocalRuntime,
    mountedRef,
    setAddServerFormOpen: (open) => setDialog(open ? 'add' : null),
    loadEnvironments,
    connectEnvironment
  })

  const {
    isSaving,
    removingId,
    name,
    setName,
    pairingCode,
    setPairingCode,
    addServerFailure,
    setAddServerFailure,
    closeAddServerForm,
    addEnvironment
  } = mutations
  const { requestSwitch, requestRemove, confirmations } = useRuntimeEnvironmentConfirmations({
    connections,
    mutations,
    activeEnvironmentId: settings.activeRuntimeEnvironmentId,
    mountedRef,
    getEnvironmentLabel,
    addButtonRef
  })

  const environmentIdsKey = environments.map((environment) => environment.id).join('\n')
  useEffect(() => {
    void refreshRemoteServerUpdates()
  }, [environmentIdsKey, refreshRemoteServerUpdates])
  // A managed update leaves the server's update entry describing the old build. The store owes the
  // re-check until a running check or update settles, even if Settings closes first.
  const requestRemoteServerUpdatesRecheck = appStoreActions.requestRemoteServerUpdatesRecheck
  useEffect(() => {
    if (
      !addServerIntentSignal ||
      consumedAddServerIntentSignalRef.current === addServerIntentSignal
    ) {
      return
    }
    consumedAddServerIntentSignalRef.current = addServerIntentSignal
    // Composer deep-links must open pairing rather than just the server list.
    setDialog('add')
  }, [addServerIntentSignal, setDialog])
  const managedReload = managedCatalog.reload
  useEffect(() => {
    // Reload installs after changes to SSH hosts or unfinished moves on other mounted pages.
    if (dialog === 'install') {
      void managedReload().catch(() => {})
    }
  }, [dialog, managedReload])

  const activeValue =
    settings.activeRuntimeEnvironmentId ??
    (allowLocalRuntime ? LOCAL_RUNTIME_VALUE : NO_RUNTIME_VALUE)
  const isBusy =
    isSaving ||
    connectingId !== null ||
    switchingValue !== null ||
    removingId !== null ||
    disconnectingId !== null
  const searchEntry = canGeneratePairingUrl
    ? getRuntimeEnvironmentsSearchEntry()
    : getWebRuntimeEnvironmentsSearchEntry()
  const reloadAll = (): void => {
    void loadEnvironments()
    void managedCatalog.reload().catch(() => {})
  }

  const serverListProps: RuntimeServerListProps = {
    environments,
    detailsByEnvironmentId,
    activeRuntimeEnvironmentId: settings.activeRuntimeEnvironmentId,
    remoteServerUpdates,
    remoteServerUpdatesRunning,
    connectingId,
    switchingValue,
    disconnectingId,
    removingId,
    isBusy,
    managedCatalog,
    onConnect: (environment) => void connectEnvironment(environment),
    onDisconnect: (environment) => void disconnectEnvironment(environment),
    onRemove: requestRemove,
    onMakeDefault: (environment, trigger) => requestSwitch(environment.id, trigger),
    onMakeLocalDefault: allowLocalRuntime
      ? (trigger) => requestSwitch(LOCAL_RUNTIME_VALUE, trigger)
      : undefined,
    onCheckForUpdates: (options, trigger) =>
      openRemoteServerUpdateDialog(
        () => (trigger?.isConnected ? trigger : addButtonRef.current),
        options
      ),
    onRecheck: () => void loadEnvironments(),
    rechecking: isLoading,
    onChanged: () => {
      reloadAll()
      requestRemoteServerUpdatesRecheck()
    }
  }

  return (
    <SearchableSetting
      title={searchEntry.title}
      description={searchEntry.description}
      keywords={searchEntry.keywords}
      className="max-w-none space-y-6"
    >
      {canGeneratePairingUrl ? (
        <RuntimeShareComputerSection
          isDefault={activeValue === LOCAL_RUNTIME_VALUE && environments.length > 0}
        />
      ) : null}
      {cloudWebSessions ? (
        <CloudWebSessionsSection
          hostScope={cloudWebSessions.hostScope}
          settings={settings}
          updateSettings={cloudWebSessions.updateSettings}
        />
      ) : null}

      {/* Default-host deep links land on the list, where each row's menu changes the default. */}
      <div data-settings-section="default-runtime" className="scroll-mt-8 space-y-2">
        <RuntimeServerListHeader />
        {environments.length > 0 ? (
          <div className="flex justify-end px-4">
            <ServersViewToggle mode={viewMode} onModeChange={setViewMode} />
          </div>
        ) : null}
        {viewMode === 'map' && environments.length > 0 ? (
          // Keeps the managed-servers deep link landing on this section in map view.
          <div data-settings-section="managed-servers" className="scroll-mt-8">
            <ConnectionsMap {...serverListProps} showPhones={allowLocalRuntime} />
          </div>
        ) : (
          <RuntimeServerList {...serverListProps} />
        )}
        <RuntimeDefaultHostFallback
          allowLocalRuntime={allowLocalRuntime}
          activeValue={activeValue}
          environments={environments}
          isBusy={isBusy}
          onUseThisComputer={(trigger) => requestSwitch(LOCAL_RUNTIME_VALUE, trigger)}
        />
      </div>

      {managedCatalog.loadFailed ? (
        <p className="text-xs text-destructive">
          {t(
            'auto.components.settings.managedServers.loadFailed',
            'Topo couldn’t load SSH hosts and unfinished moves. Reopen Settings to try again.'
          )}
        </p>
      ) : null}

      {/* Why gated on the managed API: WSL hosts, like managed servers, need the desktop. */}
      {managedCatalog.api ? <WslHostsSection onChanged={reloadAll} /> : null}

      <EphemeralVmRuntimesSection />

      <RuntimeAddServerDialog
        open={dialog === 'add'}
        name={name}
        accessLink={pairingCode}
        busy={isBusy}
        failure={addServerFailure}
        onNameChange={setName}
        onAccessLinkChange={(value) => {
          setPairingCode(value)
          setAddServerFailure(null)
        }}
        onClose={closeAddServerForm}
        onCloseAutoFocus={restoreAddFocus}
        onSubmit={(allowLoopback) => void addEnvironment(allowLoopback)}
      />

      {managedCatalog.api ? (
        <RuntimeInstallServerDialog
          open={dialog === 'install'}
          api={managedCatalog.api}
          emptyTargets={managedCatalog.emptyTargets}
          loadFailed={managedCatalog.loadFailed}
          onOpenChange={(open) => setDialog(open ? 'install' : null)}
          onDeployed={async () => {
            void loadEnvironments()
            await managedCatalog.reload()
          }}
        />
      ) : null}

      {confirmations}
    </SearchableSetting>
  )
}
