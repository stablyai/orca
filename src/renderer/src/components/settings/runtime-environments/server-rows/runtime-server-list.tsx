import { Link2, Server } from 'lucide-react'
import type { ComponentProps } from 'react'
import {
  getOrcadSshDeployment,
  type PublicKnownRuntimeEnvironment
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { UpdateCheckOptions } from '../../../../../../shared/updater/update-status-types'
import { useTranslate } from '@/i18n/use-translate'
import { duplicatePairedServerNames } from '@/lib/workspace/ownership/duplicate-paired-servers'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { Button } from '../../../ui/button'
import { migrationPhaseLabel } from '../managed-servers/managed-server-copy'
import type { RuntimeHostDetails } from '../catalog/runtime-environment-host-details'
import { RuntimeServerRow } from './runtime-server-row'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { usePairedServerAgentAccess } from '../pairing/use-paired-server-agent-access'
import { ServerListRow } from '../../host-rows/ServerListRow'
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
  onOpenUpdate: () => void
  onConnect: (environment: PublicKnownRuntimeEnvironment) => void
  onDisconnect: (environment: PublicKnownRuntimeEnvironment) => void
  onRemove: (environment: PublicKnownRuntimeEnvironment) => void
  onMakeDefault: (environment: PublicKnownRuntimeEnvironment) => void
  onCheckForUpdates: (options: UpdateCheckOptions) => void
  onRecheck: () => void
  rechecking: boolean
  onChanged: () => void
  onPasteAccessLink: (trigger: HTMLButtonElement) => void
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
  onOpenUpdate,
  onConnect,
  onDisconnect,
  onRemove,
  onMakeDefault,
  onCheckForUpdates,
  onRecheck,
  rechecking,
  onChanged,
  onPasteAccessLink
}: RuntimeServerListProps): React.JSX.Element {
  const t = useTranslate()
  const { api, pending, targets, resumingId, resume, reload } = managedCatalog
  // The switch only means something while agents run on this computer.
  const agentAccess = usePairedServerAgentAccess(
    useBotsEnabled() && environments.length > 0,
    environments.map((environment) => environment.id)
  )

  if (environments.length === 0 && pending.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-10 text-center">
        <span className="flex size-10 items-center justify-center rounded-lg bg-accent text-muted-foreground">
          <Server className="size-5" />
        </span>
        <div className="text-sm font-medium">
          {t('auto.components.settings.serverList.noSavedServers', 'No saved servers')}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={(event) => onPasteAccessLink(event.currentTarget)}
        >
          <Link2 />
          {t('auto.components.settings.serverList.pasteAccessLink', 'Paste access link')}
        </Button>
      </div>
    )
  }

  const firstManagedId = environments.find((environment) => getOrcadSshDeployment(environment))?.id
  return (
    <div
      data-settings-section={firstManagedId ? undefined : 'managed-servers'}
      className="divide-y divide-border rounded-lg border border-border bg-card"
    >
      {environments.map((environment) => {
        const rowProps = {
          environment,
          duplicateOfNames: duplicatePairedServerNames(environments, environment.id),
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
          onOpenUpdate,
          onConnect,
          onDisconnect,
          onRemove,
          onMakeDefault,
          onCheckForUpdates,
          onRefreshSshTargets: () => void reload().catch(() => {}),
          onRecheck,
          rechecking,
          agentAccess: agentAccess.servers.get(environment.id),
          onAgentAccessChange: agentAccess.setAccess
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
          name={targets.find((target) => target.id === row.sshTargetId)?.label ?? row.name}
          meta={<span className="truncate">{migrationPhaseLabel(row.phase, t)}</span>}
          status={{
            label: t('auto.components.settings.serverList.movePaused', 'Move paused'),
            tone: 'muted'
          }}
          primaryAction={
            <Button
              type="button"
              size="xs"
              variant="outline"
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
