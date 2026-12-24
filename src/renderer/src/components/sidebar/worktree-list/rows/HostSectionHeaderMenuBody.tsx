import React, { useCallback, useState } from 'react'
import {
  AlertTriangle,
  EyeOff,
  Link2,
  Pencil,
  Plug,
  Play,
  PlugZap,
  RefreshCw,
  Settings2,
  Trash2
} from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { sshConnectVerb } from '@/ssh/ssh-connect-verb'
import { formatSshUserFacingError } from '@/components/settings/ssh/targets/ssh-user-facing-error'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  isDirectUserPairedRuntimeEnvironment,
  runtimePairingRepairRoute
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { describeRuntimeCompatBlock } from '@/runtime/hosts/display/runtime-host-copy'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { HostHeaderRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { buildHostHeaderMenuModel } from '../../host-lifecycle/host-header-menu-items'
import { selectStartableStoppedWslDistro } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { HostRenameDialog } from '../../host-lifecycle/HostRenameDialog'
import { HostRemoveDialog } from '../../host-lifecycle/HostRemoveDialog'
import { RuntimeRepairDialog } from '../../../runtime-access/RuntimeRepairDialog'
import {
  isHostAccessRevoked,
  rejectedHostMessage
} from '../../../runtime-access/rejected-host-repair'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveHostRemoval } from '../../host-lifecycle/host-rename-remove'
import { translateHostDisplayLabel } from '../../../../runtime/hosts/display/execution-host-label'
import { runWithFinally } from '@/lib/run-with-finally'
import { relayedWslHostOf } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { wakeRelayedWslHost } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-wake'
import { setRemoteHostHidden } from '@/runtime/hosts/hidden/hidden-remote-hosts'

function blockedTitle(
  reason: 'client-too-old' | 'server-too-old',
  t: Translate = translate
): string {
  return reason === 'server-too-old'
    ? t('auto.components.sidebar.HostSectionHeaderMenu.5b8b4b6a01', 'Update server required')
    : t('auto.components.sidebar.HostSectionHeaderMenu.9b3c1d2e44', 'Update client required')
}

// Shared sidebar host rows route to connection-specific management pages in Settings.
function openManageHost(row: HostHeaderRow): void {
  const state = useAppStore.getState()
  if (row.kind === 'runtime') {
    const parsed = parseExecutionHostId(row.hostId)
    state.openSettingsTarget({
      pane: 'servers',
      repoId: null,
      sectionId: parsed?.kind === 'runtime' ? parsed.environmentId : undefined
    })
  } else if (row.kind === 'ssh') {
    state.openSettingsTarget({ pane: 'ssh', repoId: null, sectionId: 'ssh' })
  } else {
    state.openSettingsTarget({ pane: 'general', repoId: null })
  }
  state.openSettingsPage()
}

export function HostSectionHeaderMenuBody({
  row,
  onBusyChange
}: {
  row: HostHeaderRow
  onBusyChange: (busy: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [renameOpen, setRenameOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [repairOpen, setRepairOpen] = useState(false)
  const mountedRef = useMountedRef()
  const sshStatus = useAppStoreKey('sshConnectionStates', (sshConnectionStates) => {
    const parsed = parseExecutionHostId(row.hostId)
    if (parsed?.kind !== 'ssh') {
      return null
    }
    return sshConnectionStates.get(parsed.targetId)?.status ?? null
  })

  const parsedHost = parseExecutionHostId(row.hostId)
  const runtimeEnvironmentId = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null
  const repairRoute = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) => {
    const environment = runtimeEnvironments.find((entry) => entry.id === runtimeEnvironmentId)
    return environment ? runtimePairingRepairRoute(environment) : 'access-link'
  })
  const repairableWithAccessLink = repairRoute === 'access-link'
  const stoppedWslDistro = useAppStore((s) =>
    selectStartableStoppedWslDistro(s, runtimeEnvironmentId)
  )
  const model = buildHostHeaderMenuModel({
    kind: row.kind,
    health: row.health,
    sshConnected: sshStatus === 'connected',
    compatibility: row.compatibility,
    blockedReason: row.blockedReason,
    repairableWithAccessLink,
    wslDistroStopped: stoppedWslDistro !== null
  })
  const removalTarget = resolveHostRemoval(row.hostId)
  // Asleep on its paired machine: nothing automatic wakes it, so the person's Wake is here.
  const asleep = row.health === 'suspended' ? relayedWslHostOf(row.hostId) : null

  const handleManage = useCallback(() => {
    openManageHost(row)
  }, [row])

  const handleHide = useCallback(() => {
    const label = translateHostDisplayLabel(row)
    void setRemoteHostHidden(row.hostId, true).then(
      () => {
        toast.success(
          translate(
            'settings.remoteHosts.hiddenToast',
            '{{name}} is hidden. Re-enable it anytime in Settings.',
            { name: label }
          )
        )
      },
      (err: unknown) => {
        toast.error(
          readIpcErrorDetail(err) ??
            translate('settings.remoteHosts.toggleFailed', 'Failed to update host visibility')
        )
      }
    )
  }, [row])

  const runSshAction = useCallback(
    async (action: 'connect' | 'disconnect') => {
      const parsed = parseExecutionHostId(row.hostId)
      if (parsed?.kind !== 'ssh') {
        return
      }
      onBusyChange(true)
      await runWithFinally(
        async () => {
          try {
            await window.api.ssh[action]({ targetId: parsed.targetId })
          } catch (err) {
            toast.error(
              err instanceof Error
                ? formatSshUserFacingError(err.message)
                : action === 'connect'
                  ? translate(
                      'auto.components.sidebar.HostSectionHeaderMenu.2c29e2de68',
                      'Connection failed'
                    )
                  : translate(
                      'auto.components.sidebar.HostSectionHeaderMenu.bf07aee59e',
                      'Disconnect failed'
                    )
            )
          }
        },
        () => {
          if (mountedRef.current) {
            onBusyChange(false)
          }
        }
      )
    },
    [mountedRef, onBusyChange, row.hostId]
  )

  const handleCheckConnection = useCallback(async () => {
    const parsed = parseExecutionHostId(row.hostId)
    if (parsed?.kind !== 'runtime') {
      return
    }
    onBusyChange(true)
    // Discard cached compatibility so this check re-evaluates version skew.
    clearRuntimeCompatibilityCache(parsed.environmentId)
    // Managed SSH can repair revoked pairing; connect retries it rather than rereading refusal.
    const retryPairing = row.blockedReason === 'access-revoked' && repairRoute === 'ssh'
    await runWithFinally(
      async () => {
        try {
          const selector = parsed.environmentId
          const response = await (retryPairing
            ? // Re-pairing needs time for SSH, readiness and two handshakes.
              window.api.runtimeEnvironments.connect({ selector, timeoutMs: 45_000 })
            : window.api.runtimeEnvironments.getStatus({
                selector,
                timeoutMs: 10_000,
                force: true
              }))
          unwrapRuntimeRpcResult<RuntimeStatus>(response)
          // Publish refreshed host status to other pickers through the shared store.
          await useAppStore.getState().readRuntimeHostStatusSnapshots()
          toast.success(
            translate(
              'auto.components.sidebar.HostSectionHeaderMenu.7f1a2b3c4d',
              '{{value0}} is reachable',
              {
                value0: row.label
              }
            )
          )
        } catch (err) {
          // Publish failed probes so the registry cannot retain stale compatibility.
          await useAppStore.getState().readRuntimeHostStatusSnapshots()
          const environment = useAppStore
            .getState()
            .runtimeEnvironments.find((entry) => entry.id === parsed.environmentId)
          if (
            environment &&
            isDirectUserPairedRuntimeEnvironment(environment) &&
            isHostAccessRevoked(readRuntimeHostStatusEntry(parsed.environmentId))
          ) {
            toast.error(rejectedHostMessage(row.label), {
              action: {
                label: translate(
                  'auto.components.sidebar.HostSectionHeaderMenu.repair',
                  'Re-pair…'
                ),
                // A scrolled-away row's dialog is gone; its Settings row offers the same Re-pair.
                onClick: () => (mountedRef.current ? setRepairOpen(true) : openManageHost(row))
              }
            })
            return
          }
          toast.error(
            readIpcErrorDetail(err) ??
              translate(
                'auto.components.sidebar.HostSectionHeaderMenu.2c29e2de68',
                'Connection failed'
              )
          )
        }
      },
      () => {
        if (mountedRef.current) {
          onBusyChange(false)
        }
      }
    )
  }, [mountedRef, onBusyChange, repairRoute, row])

  return (
    <>
      <DropdownMenuContent side="right" align="start" sideOffset={8} className="w-56">
        {model.actions.includes('runtime-repair') && (
          <>
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() => setRepairOpen(true)}
            >
              <Link2 className="size-3.5" />
              {t('auto.components.sidebar.HostSectionHeaderMenu.repair', 'Re-pair…')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {model.actions.includes('wsl-start') && runtimeEnvironmentId && (
          <>
            <DropdownMenuItem
              onSelect={() => void startWslHostAndReloadProjects(runtimeEnvironmentId)}
            >
              <Play className="size-3.5" />
              {t('components.native-chat.hostOutage.startDistro', 'Start {{distro}}', {
                distro: stoppedWslDistro
              })}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {asleep?.idle && (
          <>
            <DropdownMenuItem onSelect={() => void wakeRelayedWslHost(asleep)}>
              <Play className="size-3.5" />
              {t('hosts.relayedWsl.wake', 'Wake')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {model.blocked && (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  onSelect={() => openManageHost(row)}
                >
                  <AlertTriangle className="size-3.5" />
                  {blockedTitle(model.blocked.reason, t)}
                </DropdownMenuItem>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={6} className="max-w-72">
                {row.compatibility ? describeRuntimeCompatBlock(row.compatibility, t) : null}
              </TooltipContent>
            </Tooltip>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuLabel className="truncate text-[11px] font-medium text-muted-foreground">
          {translateHostDisplayLabel(row)}
        </DropdownMenuLabel>
        {model.actions.includes('rename') && (
          <DropdownMenuItem onSelect={() => setRenameOpen(true)}>
            <Pencil className="size-3.5" />
            {t('auto.components.sidebar.HostSectionHeaderMenu.8d1e2f3a4b', 'Rename…')}
          </DropdownMenuItem>
        )}
        {model.actions.includes('ssh-reconnect') && (
          <DropdownMenuItem onSelect={() => void runSshAction('connect')}>
            <Plug className="size-3.5" />
            {sshConnectVerb(sshStatus, t)}
          </DropdownMenuItem>
        )}
        {model.actions.includes('ssh-disconnect') && (
          <DropdownMenuItem onSelect={() => void runSshAction('disconnect')}>
            <PlugZap className="size-3.5" />
            {t('auto.components.sidebar.HostSectionHeaderMenu.59b553e2aa', 'Disconnect')}
          </DropdownMenuItem>
        )}
        {model.actions.includes('runtime-check-connection') && (
          <DropdownMenuItem onSelect={() => void handleCheckConnection()}>
            <RefreshCw className="size-3.5" />
            {t('auto.components.sidebar.HostSectionHeaderMenu.2d3e4f5a6b', 'Check connection')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={handleManage}>
          <Settings2 className="size-3.5" />
          {t('auto.components.sidebar.HostSectionHeaderMenu.3c4d5e6f7a', 'Manage host…')}
        </DropdownMenuItem>
        {model.actions.includes('hide') && (
          <DropdownMenuItem onSelect={handleHide}>
            <EyeOff className="size-3.5" />
            {t('settings.remoteHosts.hideHost', 'Hide host')}
          </DropdownMenuItem>
        )}
        {model.actions.includes('remove') && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() => setRemoveOpen(true)}
            >
              <Trash2 className="size-3.5" />
              {t('auto.components.sidebar.HostSectionHeaderMenu.6e7f8a9b0c', 'Remove host…')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
      <HostRenameDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        hostId={row.hostId}
        derivedLabel={row.label}
      />
      {runtimeEnvironmentId && (
        <RuntimeRepairDialog
          open={repairOpen}
          onOpenChange={setRepairOpen}
          environmentId={runtimeEnvironmentId}
          name={row.label}
        />
      )}
      {removalTarget && (
        <HostRemoveDialog
          open={removeOpen}
          onOpenChange={setRemoveOpen}
          hostId={row.hostId}
          label={row.label}
          target={removalTarget}
        />
      )}
    </>
  )
}
