import { useRef, useState } from 'react'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { Button } from '../../../ui/button'
import { RuntimeRepairDialog } from '../../../runtime-access/RuntimeRepairDialog'
import { RuntimeServerRowMenuItems } from './runtime-server-row-menu'
import { ServerListRow, ServerRowTag } from '../../host-rows/ServerListRow'
import { RuntimeSshAccessDialog } from '../ssh-access/runtime-ssh-access-dialog'
import {
  ManagedServerMenuItems,
  managedServerHasPrimaryAction,
  managedServerHasUpdateAction,
  ManagedServerPrimaryAction,
  ManagedServerUpdateAction
} from '../managed-servers/managed-server-row-content'
import { openRemoteServerUpdateDialog } from '../updates/RemoteServerUpdateDialog'

import { useTranslate } from '@/i18n/use-translate'
import { getTopodSshDeployment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { isRemoteServerUpdateInFlight } from './runtime-server-row-presentation'
import {
  useRuntimeServerRowDisplay,
  NO_SSH_TARGETS,
  type RuntimeServerRowProps
} from './use-runtime-server-row-display'

export function RuntimeServerRow(props: RuntimeServerRowProps): React.JSX.Element {
  const {
    environment,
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
  } = props
  const t = useTranslate()
  const [repairOpen, setRepairOpen] = useState(false)
  const repairTriggerRef = useRef<HTMLButtonElement>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const [sshDialogOpen, setSshDialogOpen] = useState(false)
  const { row, status, meta, footer, expanded, toggleDetails, managedForgettable } =
    useRuntimeServerRowDisplay(props)
  const actionBusy = connecting || switching || disconnecting || removing
  const repairable = row.repairRoute === 'access-link'
  // Revoked access-link tokens fail every Connect; only Re-pair can restore access.
  const canConnect = !(row.accessRevoked && repairable)
  const updateActionable = remoteUpdate?.phase === 'available' || remoteUpdate?.phase === 'failed'
  const deployment = getTopodSshDeployment(environment)
  const sshAccess = environment.sshAccess
  const pendingSshAccess = environment.pendingSshAccessOperation

  // Connected transport with no runtime answer needs a fresh probe.
  const needsRecheck =
    row.connectionState === 'runtime-unavailable' ||
    row.connectionState === 'workspace-window-closed'
  // Recovery wins ahead of Connect/Retry; healthy outdated SSH-managed rows show Update inline.
  const primary: 'managed' | 'repair' | 'connect' | 'retry' | 'recheck' | 'managed-update' | null =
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
            : managed && managedServerHasUpdateAction(managed)
              ? 'managed-update'
              : null

  const primaryAction =
    primary === 'managed' && managed ? (
      <ManagedServerPrimaryAction lifecycle={managed} />
    ) : primary === 'managed-update' && managed ? (
      <ManagedServerUpdateAction lifecycle={managed} />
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

  const showSshAccess = sshAccessApi !== null && !deployment && !pendingSshAccess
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
            showUpdate={updateActionable && !managed}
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
            managedItems={
              managed ? (
                <ManagedServerMenuItems lifecycle={managed} forgettable={managedForgettable} />
              ) : null
            }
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
            onToggleDetails={toggleDetails}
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
          if (!event.defaultPrevented && trigger?.isConnected) {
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
