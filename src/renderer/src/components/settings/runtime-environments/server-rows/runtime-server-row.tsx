import { useRef, useState } from 'react'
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
  ServerRowDetailsToggle,
  ServerRowTag,
  isHealthyServerRowStatus,
  type ServerRowStatus
} from '../../host-rows/ServerListRow'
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
import { openRemoteServerUpdateDialog } from '../updates/RemoteServerUpdateDialog'
import { hasRemoteServerUpdateActionPhase } from '@/store/slices/runtime-host-updates/remote-server-update-eligibility'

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
  onDisconnect: (environment: PublicKnownRuntimeEnvironment) => void
  onConnect: (environment: PublicKnownRuntimeEnvironment) => void
  onRemove: (environment: PublicKnownRuntimeEnvironment) => void
  onMakeDefault?: (
    environment: PublicKnownRuntimeEnvironment,
    trigger: HTMLButtonElement | null
  ) => void
  /** Desktop only: send new projects back to this computer from the default server's menu. */
  onMakeLocalDefault?: (trigger: HTMLButtonElement | null) => void
  onCheckForUpdates?: (options: UpdateCheckOptions, trigger: HTMLButtonElement | null) => void
  onChanged?: () => void
  /** Re-reads SSH hosts; the route dialog lists them. */
  onRefreshSshTargets?: () => void
  /** Re-probes every server; offered when the host answered but Orca didn't. */
  onRecheck?: () => void
  rechecking?: boolean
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
  onDisconnect,
  onConnect,
  onRemove,
  onMakeDefault,
  onMakeLocalDefault,
  onCheckForUpdates,
  onChanged,
  onRefreshSshTargets,
  onRecheck,
  rechecking = false
}: RuntimeServerRowProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [repairOpen, setRepairOpen] = useState(false)
  const repairTriggerRef = useRef<HTMLButtonElement>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const [sshDialogOpen, setSshDialogOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const row = useRuntimeServerRowState(environment, details)
  const managedForgettable = managed ? managedServerForgettable(managed, row.serverReplaced) : false
  const actionBusy = connecting || switching || disconnecting || removing
  const repairable = row.repairRoute === 'access-link'
  // Revoked access-link tokens fail every Connect; only Re-pair can restore access.
  const canConnect = !(row.accessRevoked && repairable)
  const updateActionable = hasRemoteServerUpdateActionPhase(remoteUpdate) && !row.updateWithdrawn
  const deployment = getOrcadSshDeployment(environment)
  const sshAccess = environment.sshAccess
  const pendingSshAccess = environment.pendingSshAccessOperation

  // Connected transport with no runtime answer needs a fresh probe.
  const needsRecheck =
    row.connectionState === 'runtime-unavailable' ||
    row.connectionState === 'workspace-window-closed'
  // Updates live in the row menu and the list's Update all, so the row keeps only recovery actions.
  const primary: 'managed' | 'repair' | 'connect' | 'retry' | 'recheck' | null =
    managed && managedServerHasPrimaryAction(managed)
      ? 'managed'
      : row.accessRevoked && repairable
        ? 'repair'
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
  const availableText = row.updateWithdrawn
    ? null
    : (getRuntimeServerAvailableUpdateText(remoteUpdate, t) ??
      (managed?.status?.availableUpdate
        ? t('auto.components.settings.RemoteServerUpdateStatus.available', 'Update available')
        : null))
  const availableVersion =
    !row.updateWithdrawn && remoteUpdate?.phase === 'available'
      ? getRuntimeServerVersionText(undefined, remoteUpdate.targetVersion, t)
      : null
  const infoParts = [sshRoute ?? address, versionText].filter(Boolean)
  const newerThanAppText = getRuntimeServerNewerThanAppText(remoteUpdate, t)

  // Narrow rows that already spell out the status leave the full problem to Details.
  const problemYieldsToStatus = !isHealthyServerRowStatus(status)
  const meta = problemLine ? (
    <>
      <span
        className={cn(
          // Shrinks first so the status label before it stays readable.
          'min-w-0 shrink-100 truncate',
          problemLine.destructive && 'text-destructive',
          problemYieldsToStatus && '@max-xs/server-row:hidden'
        )}
      >
        {problemLine.text}
      </span>
      <span
        aria-hidden
        className={cn('shrink-0', problemYieldsToStatus && '@max-xs/server-row:hidden')}
      >
        ·
      </span>
      <ServerRowDetailsToggle expanded={expanded} onToggle={() => setExpanded((v) => !v)} />
    </>
  ) : (
    <span className="flex min-w-0 flex-1 shrink-100 items-center gap-1 overflow-hidden">
      {infoParts.length > 0 ? (
        <span className="min-w-0 shrink-100 truncate">{infoParts.join(' · ')}</span>
      ) : null}
      {availableVersion ? (
        <span
          className="max-w-full shrink-0 truncate text-status-warning"
          title={availableText ?? undefined}
        >
          {t('auto.components.settings.serverList.updateArrow', '→ {{version}}', {
            version: availableVersion
          })}
        </span>
      ) : availableText ? (
        <span className="max-w-full shrink-0 truncate text-status-warning" title={availableText}>
          {availableText}
        </span>
      ) : null}
      {newerThanAppText ? (
        <span className="min-w-0 truncate" title={newerThanAppText}>
          {newerThanAppText}
        </span>
      ) : null}
    </span>
  )

  const primaryAction =
    primary === 'managed' && managed ? (
      <ManagedServerPrimaryAction lifecycle={managed} />
    ) : primary === 'repair' ? (
      <Button
        ref={repairTriggerRef}
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => setRepairOpen(true)}
        disabled={actionBusy}
      >
        {t('auto.components.settings.RuntimeEnvironmentsPane.repair', 'Re-pair…')}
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

  const managedRowProps = managed
    ? { lifecycle: managed, forgettable: managedForgettable, updateWithdrawn: row.updateWithdrawn }
    : null
  const showSshAccess = sshAccessApi !== null && !deployment && !pendingSshAccess
  const footer =
    pendingSshAccess ||
    expanded ||
    (managed && managedServerHasConfirmation(managed, managedForgettable, row.updateWithdrawn)) ? (
      <>
        {pendingSshAccess && sshAccessApi ? (
          <RuntimeSshAccessControl
            api={sshAccessApi}
            environment={environment}
            targets={sshTargets}
            onChanged={() => onChanged?.()}
          />
        ) : null}
        {managedRowProps ? <ManagedServerConfirmations {...managedRowProps} /> : null}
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
        name={
          deployment
            ? (sshTargets.find((target) => target.id === deployment.sshTargetId)?.label ??
              environment.name)
            : row.title
        }
        descriptor={row.hostDescriptorText}
        layout="inline-status"
        chips={
          <>
            {isActive ? (
              <ServerRowTag>
                {t('auto.components.settings.serverList.defaultChip', 'Default')}
              </ServerRowTag>
            ) : null}
            {!deployment && (sshAccess || environment.connectionDependency === 'ssh-tunnel') ? (
              <ServerRowTag>
                {t('auto.components.settings.serverList.sshTunnelChip', 'SSH tunnel')}
              </ServerRowTag>
            ) : null}
          </>
        }
        meta={meta}
        status={status}
        primaryAction={primaryAction}
        menuTriggerRef={menuTriggerRef}
        menuItems={
          <RuntimeServerRowMenuItems
            showUpdate={updateActionable}
            updateDisabled={
              remoteServerUpdatesRunning || isRemoteServerUpdateInFlight(remoteUpdate)
            }
            showConnect={
              !row.isReachable && canConnect && primary !== 'connect' && primary !== 'retry'
            }
            showDisconnect={row.isReachable}
            showMakeDefault={Boolean(onMakeDefault) && !isActive}
            showMakeLocalDefault={Boolean(onMakeLocalDefault) && isActive}
            sshAccessLinked={showSshAccess ? Boolean(sshAccess) : null}
            detailsExpanded={expanded}
            actionBusy={actionBusy}
            isBusy={isBusy}
            connectDisabled={row.connectionState === 'checking'}
            managedItems={managedRowProps ? <ManagedServerMenuItems {...managedRowProps} /> : null}
            onUpdate={() => openRemoteServerUpdateDialog(() => menuTriggerRef.current)}
            onConnect={() => onConnect(environment)}
            onDisconnect={() => onDisconnect(environment)}
            onMakeDefault={() => onMakeDefault?.(environment, menuTriggerRef.current)}
            onMakeLocalDefault={() => onMakeLocalDefault?.(menuTriggerRef.current)}
            onCheckForUpdates={
              onCheckForUpdates
                ? (options) => onCheckForUpdates(options, menuTriggerRef.current)
                : undefined
            }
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
        onCloseAutoFocus={(event) => {
          const trigger = repairTriggerRef.current ?? menuTriggerRef.current
          if (trigger?.isConnected) {
            event.preventDefault()
            trigger.focus()
          }
        }}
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
