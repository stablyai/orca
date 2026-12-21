import type { ComponentProps } from 'react'
import {
  getOrcadSshDeployment,
  type PublicKnownRuntimeEnvironment
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { UpdateCheckOptions } from '../../../../../../shared/updater/update-status-types'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getHostSettingOverride } from '../../../../../../shared/execution-host/host-setting-overrides'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { duplicatePairedServerNames } from '@/lib/workspace/ownership/duplicate-paired-servers'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { Button } from '../../../ui/button'
import { migrationPhaseLabel } from '../managed-servers/managed-server-copy'
import type { RuntimeHostDetails } from '../catalog/runtime-environment-host-details'
import { RuntimeServerRow } from './runtime-server-row'
import { ServerListRow } from '../../host-rows/ServerListRow'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import type { ManagedServerCatalog } from '../managed-servers/use-managed-server-catalog'
import { useManagedServerLifecycle } from '../managed-servers/use-managed-server-lifecycle'

type RowProps = ComponentProps<typeof RuntimeServerRow>

function ManagedRuntimeServerRow({
  api,
  onChanged,
  ...props
}: Omit<RowProps, 'managed'> & {
  api: ManagedOrcadPreloadApi
  onChanged: () => void
}): React.JSX.Element {
  const lifecycle = useManagedServerLifecycle({ api, environment: props.environment, onChanged })
  return <RuntimeServerRow {...props} managed={lifecycle} onChanged={onChanged} />
}

type RuntimeServerListProps = {
  environments: PublicKnownRuntimeEnvironment[]
  detailsByEnvironmentId: Record<string, RuntimeHostDetails>
  activeRuntimeEnvironmentId: string | null | undefined
  remoteServerUpdates: Map<string, RemoteServerUpdateEntry>
  remoteServerUpdatesRunning: boolean
  connectingId: string | null
  switchingValue: string | null
  disconnectingId: string | null
  removingId: string | null
  isBusy: boolean
  managedCatalog: ManagedServerCatalog
  onConnect: (environment: PublicKnownRuntimeEnvironment) => void
  onDisconnect: (environment: PublicKnownRuntimeEnvironment) => void
  onRemove: (environment: PublicKnownRuntimeEnvironment) => void
  onMakeDefault: (
    environment: PublicKnownRuntimeEnvironment,
    trigger: HTMLButtonElement | null
  ) => void
  onMakeLocalDefault?: (trigger: HTMLButtonElement | null) => void
  onRename?: (
    environment: PublicKnownRuntimeEnvironment,
    hostId: ExecutionHostId,
    derivedTitle: string,
    trigger: HTMLButtonElement | null
  ) => void
  onCheckForUpdates: (options: UpdateCheckOptions, trigger: HTMLButtonElement | null) => void
  onRecheck: () => void
  rechecking: boolean
  onChanged: () => void
}

export function RuntimeServerList({
  environments,
  detailsByEnvironmentId,
  activeRuntimeEnvironmentId,
  remoteServerUpdates,
  remoteServerUpdatesRunning,
  connectingId,
  switchingValue,
  disconnectingId,
  removingId,
  isBusy,
  managedCatalog,
  onConnect,
  onDisconnect,
  onRemove,
  onMakeDefault,
  onMakeLocalDefault,
  onRename,
  onCheckForUpdates,
  onRecheck,
  rechecking,
  onChanged
}: RuntimeServerListProps): React.JSX.Element {
  const t = useTranslate()
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const { api, pending, targets, resumingId, resume, reload } = managedCatalog

  if (environments.length === 0 && pending.length === 0) {
    // The Servers caption above already holds Add server, so the empty list is one quiet line.
    return (
      <p className="border-x border-transparent px-4 text-xs text-muted-foreground">
        {t('auto.components.settings.serverList.noServers', 'No servers')}
      </p>
    )
  }

  const firstManagedId = environments.find((environment) => getOrcadSshDeployment(environment))?.id
  return (
    <div
      data-settings-section={firstManagedId ? undefined : 'managed-servers'}
      className={cn(
        'divide-y divide-border rounded-lg border border-border bg-card',
        // Past five servers the list scrolls in its card; the cap shows about five and a half rows.
        environments.length + pending.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
          'max-h-[20rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
      )}
    >
      {environments.map((environment) => {
        const rowProps = {
          environment,
          duplicateOfNames: duplicatePairedServerNames(environments, environment.id, (other) =>
            selectExecutionHostDisplayLabel(
              useAppStore.getState(),
              toRuntimeExecutionHostId(other.id),
              { t }
            )
          ),
          details: detailsByEnvironmentId[environment.id],
          isActive: activeRuntimeEnvironmentId === environment.id,
          remoteUpdate: remoteServerUpdates.get(environment.id),
          remoteServerUpdatesRunning,
          connecting: connectingId === environment.id,
          switching: switchingValue === environment.id,
          disconnecting: disconnectingId === environment.id,
          removing: removingId === environment.id,
          isBusy,
          sshAccessApi: api ?? null,
          sshTargets: targets,
          onConnect,
          onDisconnect,
          onRemove,
          onMakeDefault,
          onMakeLocalDefault,
          onRename,
          onCheckForUpdates,
          onRefreshSshTargets: () => void reload().catch(() => {}),
          onRecheck,
          rechecking
        }
        const row =
          api && getOrcadSshDeployment(environment) ? (
            <ManagedRuntimeServerRow {...rowProps} api={api} onChanged={onChanged} />
          ) : (
            <RuntimeServerRow {...rowProps} onChanged={onChanged} />
          )
        // Preserve the managed-servers deep link on the first managed row.
        return environment.id === firstManagedId ? (
          <div key={environment.id} data-settings-section="managed-servers" className="scroll-mt-8">
            {row}
          </div>
        ) : (
          <div key={environment.id}>{row}</div>
        )
      })}
      {pending.map((row) => (
        <ServerListRow
          key={row.migrationId}
          layout="inline-status"
          name={
            getHostSettingOverride(
              { hostSettingOverrides },
              toSshExecutionHostId(row.sshTargetId),
              'displayLabel'
            ) ??
            targets.find((target) => target.id === row.sshTargetId)?.label ??
            row.name
          }
          meta={<span className="truncate">{migrationPhaseLabel(row.phase, t)}</span>}
          status={{
            label: t('auto.components.settings.serverList.movePaused', 'Move paused'),
            tone: 'muted'
          }}
          primaryAction={
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={resumingId !== null}
              onClick={() => void resume(row)}
            >
              {resumingId === row.migrationId ? <LoadingSpinner className="size-3" /> : null}
              {t('auto.components.settings.managedServers.pending.resume', 'Resume')}
            </Button>
          }
        />
      ))}
    </div>
  )
}
