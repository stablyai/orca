import { useState } from 'react'
import { Link2 } from 'lucide-react'
import {
  getOrcadSshDeployment,
  type PublicKnownRuntimeEnvironment
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { UpdateCheckOptions } from '../../../../../../shared/updater/update-status-types'
import { getRuntimeServerProblemLine, getRuntimeServerRoute } from './runtime-server-row-meta'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { Button } from '../../../ui/button'
import type { RuntimeHostDetails } from '../catalog/runtime-environment-host-details'
import {
  formatRuntimeEndpointAddress,
  getRuntimeServerAvailableUpdateText,
  getRuntimeServerNewerThanAppText,
  getRuntimeServerStatusIndicator,
  getRuntimeServerVersionText,
  isRemoteServerUpdateInFlight
} from './runtime-server-row-presentation'
import { RuntimeRepairDialog } from '../../../runtime-access/RuntimeRepairDialog'
import { RuntimeServerRowDetails } from './runtime-server-row-details'
import { RuntimeServerRowMenuItems } from './runtime-server-row-menu'
import { useRuntimeServerRowState } from './runtime-server-row-state'
import {
  ServerListRow,
  ServerRowChip,
  ServerRowDetailsToggle,
  type ServerRowStatus
} from '../../host-rows/ServerListRow'
import {
  PairedHostServerAccessSwitches,
  usePairedHostServers
} from '../pairing/PairedHostServerAccessSwitches'
import { RuntimeSshAccessControl } from '../ssh-access/RuntimeSshAccessControl'
import { RuntimeSshAccessDialog } from '../ssh-access/runtime-ssh-access-dialog'
import {
  getManagedServerSummary,
  ManagedServerConfirmations,
  ManagedServerDetailLines,
  managedServerHasConfirmation,
  ManagedServerMenuItems,
  managedServerHasPrimaryAction,
  managedServerForgettable,
  ManagedServerPrimaryAction
} from '../managed-servers/managed-server-row-content'
import type { ManagedServerLifecycle } from '../managed-servers/use-managed-server-lifecycle'
import type { PairedServerListItem } from '../../../../../../shared/rpc-contract/paired-server-asks-params'
import { PairedServerAgentAccessSwitch } from '../pairing/PairedServerAgentAccessSwitch'
import { pairedServerAccessUnsupported } from '../pairing/use-paired-server-agent-access'

const NO_SSH_TARGETS: SshTarget[] = []
const NO_DUPLICATES: readonly string[] = []

type RuntimeServerRowProps = {
  environment: PublicKnownRuntimeEnvironment
  /** Other saved servers with this one's host key: the same machine paired twice. */
  duplicateOfNames?: readonly string[]
  details: RuntimeHostDetails | undefined
  isActive: boolean
  remoteUpdate: RemoteServerUpdateEntry | undefined
  remoteServerUpdatesRunning: boolean
  connecting: boolean
  switching: boolean
  disconnecting: boolean
  removing: boolean
  isBusy: boolean
  /** The SSH-access API and hosts; absent where managed servers aren't available (web). */
  sshAccessApi?: Pick<ManagedOrcadPreloadApi, 'linkSshAccess' | 'unlinkSshAccess'> | null
  sshTargets?: SshTarget[]
  managed?: ManagedServerLifecycle | null
  onOpenUpdate: () => void
  onDisconnect: (environment: PublicKnownRuntimeEnvironment) => void
  onConnect: (environment: PublicKnownRuntimeEnvironment) => void
  onRemove: (environment: PublicKnownRuntimeEnvironment) => void
  onMakeDefault?: (environment: PublicKnownRuntimeEnvironment) => void
  onCheckForUpdates?: (options: UpdateCheckOptions) => void
  onChanged?: () => void
  /** Re-reads SSH hosts; the route dialog lists them. */
  onRefreshSshTargets?: () => void
  /** Re-probes every server; offered when the host answered but Orca didn't. */
  onRecheck?: () => void
  rechecking?: boolean
  /** Whether this server's agents may message agents here; absent while unread or agents are off. */
  agentAccess?: PairedServerListItem
  onAgentAccessChange?: (environmentId: string, allowed: boolean) => void
}

export function RuntimeServerRow({
  environment,
  duplicateOfNames = NO_DUPLICATES,
  details,
  isActive,
  remoteUpdate,
  remoteServerUpdatesRunning,
  connecting,
  switching,
  disconnecting,
  removing,
  isBusy,
  sshAccessApi = null,
  sshTargets = NO_SSH_TARGETS,
  managed = null,
  onOpenUpdate,
  onDisconnect,
  onConnect,
  onRemove,
  onMakeDefault,
  onCheckForUpdates,
  onChanged,
  onRefreshSshTargets,
  onRecheck,
  rechecking = false,
  agentAccess,
  onAgentAccessChange
}: RuntimeServerRowProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [repairOpen, setRepairOpen] = useState(false)
  const [sshDialogOpen, setSshDialogOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const row = useRuntimeServerRowState(environment, details)
  // A server that runs agents here is paired to servers of its own; their switches show on its row.
  const hostServers = usePairedHostServers(environment.id)
  const managedForgettable = managed ? managedServerForgettable(managed, row.serverReplaced) : false
  const actionBusy = connecting || switching || disconnecting || removing
  const repairable = row.repairRoute === 'access-link'
  // Revoked access-link tokens fail every Connect; only Re-pair can restore access.
  const canConnect = !(row.accessRevoked && repairable)
  const updateActionable = remoteUpdate?.phase === 'available' || remoteUpdate?.phase === 'failed'
  const deployment = getOrcadSshDeployment(environment)
  const sshAccess = environment.sshAccess
  const pendingSshAccess = environment.pendingSshAccessOperation

  // Connected transport with no runtime answer needs a fresh probe.
  const needsRecheck =
    row.connectionState === 'runtime-unavailable' ||
    row.connectionState === 'workspace-window-closed'
  const primary: 'managed' | 'repair' | 'update' | 'connect' | 'retry' | 'recheck' | null =
    managed && managedServerHasPrimaryAction(managed)
      ? 'managed'
      : row.accessRevoked && repairable
        ? 'repair'
        : updateActionable
          ? 'update'
          : // Do not race the unanswered initial probe with Connect.
            !row.isReachable && canConnect && row.connectionState !== 'checking'
            ? row.probeFailed
              ? 'retry'
              : 'connect'
            : needsRecheck && onRecheck
              ? 'recheck'
              : null

  const status: ServerRowStatus = getRuntimeServerStatusIndicator(
    {
      connectionState: row.connectionState,
      accessRevoked: row.accessRevoked,
      compatibilityBlocked: row.compatibilityBlocked,
      probeFailed: row.probeFailed,
      connecting,
      disconnecting,
      remoteUpdate,
      managedNotRunning: Boolean(managed?.status && !managed.status.activeVersion)
    },
    t
  )

  const endpoint =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId)?.endpoint ??
    environment.endpoints[0]?.endpoint ??
    null
  const sshRoute = getRuntimeServerRoute(environment, sshTargets, t)
  const address = formatRuntimeEndpointAddress(endpoint ?? undefined)
  const problemLine = getRuntimeServerProblemLine(
    {
      environment,
      row,
      remoteUpdate,
      managedStatusError: managed?.statusError ?? null,
      managedSummary: managed ? getManagedServerSummary(managed, t) : null,
      address,
      duplicateOfNames
    },
    t,
    intlLocale
  )

  const versionText = getRuntimeServerVersionText(
    remoteUpdate,
    managed?.status?.activeAppVersion ??
      managed?.status?.activeVersion ??
      row.descriptorStatus?.appVersion,
    t
  )
  const availableText =
    getRuntimeServerAvailableUpdateText(remoteUpdate, t) ??
    (managed?.status?.availableUpdate
      ? t('auto.components.settings.RemoteServerUpdateStatus.available', 'Update available')
      : null)
  const availableVersion =
    remoteUpdate?.phase === 'available'
      ? getRuntimeServerVersionText(undefined, remoteUpdate.targetVersion, t)
      : null
  const infoParts = [sshRoute ?? address, versionText].filter(Boolean)
  const newerThanAppText = getRuntimeServerNewerThanAppText(remoteUpdate, t)

  const meta = problemLine ? (
    <>
      <span className={cn('truncate', problemLine.destructive && 'text-destructive')}>
        {problemLine.text}
      </span>
      <span aria-hidden>·</span>
      <ServerRowDetailsToggle expanded={expanded} onToggle={() => setExpanded((v) => !v)} />
    </>
  ) : (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 @max-[18rem]/server-row:gap-x-1 @max-[14rem]/server-row:gap-x-0.5 @max-[14rem]/server-row:text-2xs">
      {infoParts.length > 0 ? (
        <span className="max-w-full truncate">{infoParts.join(' · ')}</span>
      ) : null}
      {availableText ? (
        <span className="max-w-full truncate text-status-warning">
          {availableVersion ? (
            <>
              <span className="@max-[18rem]/server-row:hidden">{availableText}</span>
              <span className="@[18rem]/server-row:hidden">
                {infoParts.length > 0 ? (
                  <span
                    aria-hidden
                    className="me-1 text-muted-foreground @max-[14rem]/server-row:me-0.5"
                  >
                    ·
                  </span>
                ) : null}
                {availableVersion}
              </span>
            </>
          ) : (
            availableText
          )}
        </span>
      ) : null}
      {newerThanAppText ? (
        <span className="max-w-full wrap-anywhere text-xs">{newerThanAppText}</span>
      ) : null}
    </span>
  )

  const primaryAction =
    primary === 'managed' && managed ? (
      <ManagedServerPrimaryAction lifecycle={managed} />
    ) : primary === 'repair' ? (
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={() => setRepairOpen(true)}
        disabled={actionBusy}
      >
        <Link2 />
        {t('auto.components.settings.RuntimeEnvironmentsPane.repair', 'Re-pair…')}
      </Button>
    ) : primary === 'update' ? (
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={onOpenUpdate}
        disabled={remoteServerUpdatesRunning || isRemoteServerUpdateInFlight(remoteUpdate)}
      >
        {t('auto.components.settings.RuntimeEnvironmentsPane.updateServer', 'Update')}
      </Button>
    ) : primary === 'recheck' ? (
      <Button type="button" variant="ghost" size="xs" onClick={onRecheck} disabled={rechecking}>
        {rechecking ? <LoadingSpinner className="size-3" /> : null}
        {t('auto.components.settings.serverList.retry', 'Retry')}
      </Button>
    ) : primary === 'connect' || primary === 'retry' ? (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => onConnect(environment)}
        disabled={actionBusy || row.connectionState === 'checking'}
      >
        {connecting ? <LoadingSpinner className="size-3" /> : null}
        {primary === 'retry'
          ? t('auto.components.settings.serverList.retry', 'Retry')
          : t('auto.components.settings.RuntimeEnvironmentsPane.connect', 'Connect')}
      </Button>
    ) : null

  const showSshAccess = sshAccessApi !== null && !deployment && !pendingSshAccess
  const name = deployment
    ? (sshTargets.find((target) => target.id === deployment.sshTargetId)?.label ?? environment.name)
    : row.title
  const footer =
    agentAccess ||
    hostServers.length > 0 ||
    pendingSshAccess ||
    expanded ||
    (managed && managedServerHasConfirmation(managed, managedForgettable)) ? (
      <>
        {agentAccess ? (
          <PairedServerAgentAccessSwitch
            variant="settings"
            serverName={environment.name}
            checked={agentAccess.access === 'allowed'}
            unsupported={
              pairedServerAccessUnsupported(
                agentAccess,
                row.effectiveDetails?.runtimeStatus?.capabilities
              ) === true
            }
            onCheckedChange={(allowed) => onAgentAccessChange?.(environment.id, allowed)}
          />
        ) : null}
        {hostServers.length > 0 ? (
          <PairedHostServerAccessSwitches
            environmentId={environment.id}
            hostName={name}
            servers={hostServers}
          />
        ) : null}
        {pendingSshAccess && sshAccessApi ? (
          <RuntimeSshAccessControl
            api={sshAccessApi}
            environment={environment}
            targets={sshTargets}
            onChanged={() => onChanged?.()}
          />
        ) : null}
        {managed ? (
          <ManagedServerConfirmations lifecycle={managed} forgettable={managedForgettable} />
        ) : null}
        {expanded ? (
          <RuntimeServerRowDetails
            endpoint={endpoint}
            details={row.effectiveDetails}
            remoteUpdate={remoteUpdate}
            problem={row.problem ?? problemLine?.text ?? null}
            sshRoute={sshRoute}
            unreachable={row.probeFailed}
          >
            {managed ? <ManagedServerDetailLines lifecycle={managed} /> : null}
          </RuntimeServerRowDetails>
        ) : null}
      </>
    ) : null

  return (
    <>
      <ServerListRow
        sectionId={environment.id}
        name={name}
        descriptor={row.hostDescriptorText}
        chips={
          <>
            {isActive ? (
              <ServerRowChip>
                {t('auto.components.settings.serverList.defaultChip', 'Default')}
              </ServerRowChip>
            ) : null}
            {!deployment && (sshAccess || environment.connectionDependency === 'ssh-tunnel') ? (
              <ServerRowChip>
                {t('auto.components.settings.serverList.sshTunnelChip', 'SSH tunnel')}
              </ServerRowChip>
            ) : null}
          </>
        }
        meta={meta}
        status={status}
        primaryAction={primaryAction}
        menuItems={
          <RuntimeServerRowMenuItems
            showUpdate={updateActionable && primary !== 'update'}
            showConnect={
              !row.isReachable && canConnect && primary !== 'connect' && primary !== 'retry'
            }
            showDisconnect={row.isReachable}
            showMakeDefault={Boolean(onMakeDefault) && !isActive}
            sshAccessLinked={showSshAccess ? Boolean(sshAccess) : null}
            detailsExpanded={expanded}
            actionBusy={actionBusy}
            isBusy={isBusy}
            connectDisabled={row.connectionState === 'checking'}
            managedItems={
              managed ? (
                <ManagedServerMenuItems lifecycle={managed} forgettable={managedForgettable} />
              ) : null
            }
            onUpdate={onOpenUpdate}
            onConnect={() => onConnect(environment)}
            onDisconnect={() => onDisconnect(environment)}
            onMakeDefault={() => onMakeDefault?.(environment)}
            onCheckForUpdates={onCheckForUpdates}
            onSshAccess={() => {
              onRefreshSshTargets?.()
              setSshDialogOpen(true)
            }}
            onToggleDetails={() => setExpanded((v) => !v)}
            onRemove={() => onRemove(environment)}
          />
        }
        footer={footer}
      />
      <RuntimeRepairDialog
        open={repairOpen}
        onOpenChange={setRepairOpen}
        environmentId={environment.id}
        name={environment.name}
      />
      {showSshAccess && sshAccessApi ? (
        <RuntimeSshAccessDialog
          open={sshDialogOpen}
          api={sshAccessApi}
          environment={environment}
          targets={sshTargets}
          onOpenChange={setSshDialogOpen}
          onChanged={() => onChanged?.()}
        />
      ) : null}
    </>
  )
}
