import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import React, { useCallback, useMemo, useRef, useState } from 'react'
import { Server } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import {
  isOwnedSshTargetId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import { pickerExecutionHosts } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import {
  isListedRemoteServer,
  runtimePairingRepairRoute
} from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getManagedOrcadSshTargetId } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import { RuntimeHostStatusRow } from './RuntimeHostStatusRow'
import { RemoteRunnerHealthCard } from './RemoteRunnerHealthCard'
import { moreSshHostsLabel } from './ssh-status-segment-copy'
import { SshHostFindPopover } from './SshHostFindPopover'
import { splitSshStatusMenuRows } from './ssh-status-menu-rows'
import { SshTargetStatusRow } from './SshTargetStatusRow'
import { syncSshConfigTargetsPassively } from '../../../runtime/hosts/ssh/ssh-config-passive-sync'
import { connectRuntimeHostAndReloadProjects } from './runtime-environment-explicit-connect'
import {
  runtimeHostBlockedCopy,
  runtimeHostBlockedRecovery,
  runtimeHostConnectionDetail,
  runtimeHostStatusForOverall,
  sshStatusForOverall
} from './remote-host-connection-status'
import type { RuntimeHostBlockedRecovery } from './remote-host-connection-status'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { RuntimeRepairDialog } from '../../runtime-access/RuntimeRepairDialog'
import type { SshConnectionStatus } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { appStoreActions } from '@/store/actions'

export const SshStatusSegment = React.memo(function SshStatusSegment(): React.JSX.Element | null {
  const t = useTranslate()
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const repos = useAppStoreKey('repos')
  const settings = useAppStoreKey('settings')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const readRuntimeHostStatusSnapshots = appStoreActions.readRuntimeHostStatusSnapshots
  const hydrateRuntimeEnvironmentStatuses = appStoreActions.hydrateRuntimeEnvironmentStatuses
  const setActiveView = appStoreActions.setActiveView
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [menuOpen, setMenuOpen] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const hasOpenedMenu = useLatchedOpen(menuOpen)
  const hasOpenedFind = useLatchedOpen(findOpen)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [repairTarget, setRepairTarget] = useState<{ id: string; label: string } | null>(null)

  const projectHostIds = useMemo(
    () => new Set(repos.flatMap((repo) => (repo.connectionId ? [repo.connectionId] : []))),
    [repos]
  )
  const hostLabelOverrides = useMemo(() => getHostDisplayLabelOverrides(settings), [settings])
  const userManagedEnvironments = useMemo(
    () => runtimeEnvironments.filter(isListedRemoteServer),
    [runtimeEnvironments]
  )
  // Why the registry: a managed server and its SSH host are one machine, shown on its active route.
  const visibleHosts = useMemo(
    () =>
      new Map(
        pickerExecutionHosts(
          buildExecutionHostRegistry({
            repos: [],
            settings,
            hostSource: 'configured-only',
            sshTargetLabels,
            sshConnectionStates,
            runtimeEnvironments: userManagedEnvironments,
            runtimeStatusByEnvironmentId,
            hostLabelOverrides
          })
        ).map((host) => [host.id, host])
      ),
    [
      hostLabelOverrides,
      runtimeStatusByEnvironmentId,
      settings,
      sshConnectionStates,
      sshTargetLabels,
      userManagedEnvironments
    ]
  )
  const targets = useMemo(
    () =>
      Array.from(sshTargetLabels.entries())
        // Hide runtime-owned per-workspace SSH targets from the user-managed host list.
        .filter(([id]) => !isOwnedSshTargetId(id) && visibleHosts.has(toSshExecutionHostId(id)))
        .map(([id, label]) => {
          const state = sshConnectionStates.get(id)
          return {
            id,
            label: visibleHosts.get(toSshExecutionHostId(id))?.label || label,
            status: state?.status ?? ('disconnected' satisfies SshConnectionStatus)
          }
        }),
    [sshConnectionStates, sshTargetLabels, visibleHosts]
  )
  const activeRuntimeEnvironmentId = settings?.activeRuntimeEnvironmentId
  const runtimeHostRows = useMemo(
    () =>
      userManagedEnvironments
        .filter((environment) => visibleHosts.has(toRuntimeExecutionHostId(environment.id)))
        .map((environment) => {
          const statusEntry = runtimeStatusByEnvironmentId.get(environment.id)
          const registryHost = visibleHosts.get(toRuntimeExecutionHostId(environment.id))
          // Why the registry's verdict: it is the same blocked reason the sidebar and Settings show.
          const blockedReason =
            registryHost?.health === 'blocked' ? registryHost.blockedReason : undefined
          const repairRoute = runtimePairingRepairRoute(environment)
          return {
            id: environment.id,
            sshTargetId: getManagedOrcadSshTargetId(environment),
            label: registryHost?.label || environment.name || environment.id,
            blockedReason,
            blocked: blockedReason
              ? {
                  ...runtimeHostBlockedCopy(
                    blockedReason,
                    registryHost?.compatibility,
                    repairRoute,
                    t
                  ),
                  recovery: runtimeHostBlockedRecovery(blockedReason, repairRoute)
                }
              : null,
            snapshot: statusEntry?.snapshot,
            status: statusEntry?.status ?? null,
            active: activeRuntimeEnvironmentId === environment.id,
            remoteControl: statusEntry?.remoteControl ?? statusEntry?.status?.remoteControl ?? null,
            state: runtimeHostConnectionStateForEntry(statusEntry)
          }
        }),
    [
      activeRuntimeEnvironmentId,
      runtimeStatusByEnvironmentId,
      t,
      userManagedEnvironments,
      visibleHosts
    ]
  )
  // Host health is independent of active runtime selection; available remote servers remain online.
  const menuRows = useMemo(() => {
    if (!hasOpenedMenu) {
      return null
    }
    const connectedRuntimeHosts = runtimeHostRows.filter((host) =>
      isConnectedRuntimeHostState(host.state)
    )
    const inactiveRuntimeHosts = runtimeHostRows.filter(
      (host) => !isConnectedRuntimeHostState(host.state)
    )
    const {
      connected: connectedTargets,
      inactive: disconnectedTargets,
      hiddenIdleCount
    } = splitSshStatusMenuRows(targets, { projectHostIds })
    return {
      connectedRuntimeHosts,
      inactiveRuntimeHosts,
      connectedTargets,
      disconnectedTargets,
      hiddenIdleCount
    }
  }, [hasOpenedMenu, projectHostIds, runtimeHostRows, targets])
  const connectRuntimeHost = useCallback(
    async (environmentId: string): Promise<void> => {
      if (await connectRuntimeHostAndReloadProjects(environmentId)) {
        recordFeatureInteraction('ssh')
      }
    },
    [recordFeatureInteraction]
  )
  const disconnectRuntimeHost = useCallback(
    async (environmentId: string): Promise<void> => {
      try {
        await window.api.runtimeEnvironments.disconnect({ selector: environmentId })
        await readRuntimeHostStatusSnapshots()
        recordFeatureInteraction('ssh')
      } catch (err) {
        toast.error(
          readIpcErrorDetail(err) ??
            translate(
              'auto.components.status.bar.SshStatusSegment.runtime_disconnect_failed',
              'Disconnect failed'
            )
        )
      }
    },
    [recordFeatureInteraction, readRuntimeHostStatusSnapshots]
  )

  if (targets.length === 0 && runtimeHostRows.length === 0) {
    return null
  }

  let connectedHostCount = 0
  for (const target of targets) {
    if (sshStatusForOverall(target.status) === 'connected') {
      connectedHostCount += 1
    }
  }
  for (const host of runtimeHostRows) {
    if (runtimeHostStatusForOverall(host.state, host.blockedReason) === 'connected') {
      connectedHostCount += 1
    }
  }
  const openRecovery = (host: {
    id: string
    label: string
    blocked: { recovery: RuntimeHostBlockedRecovery | null } | null
  }): void => {
    // Why close first: the dialog must not open underneath the menu's focus trap.
    setMenuOpen(false)
    if (host.blocked?.recovery === 'open-settings') {
      const state = useAppStore.getState()
      state.openSettingsTarget({ pane: 'servers', repoId: null, sectionId: host.id })
      state.openSettingsPage()
      return
    }
    setRepairTarget({ id: host.id, label: host.label })
  }
  return (
    <DropdownMenu
      open={menuOpen}
      onOpenChange={(open) => {
        setMenuOpen(open)
        if (open) {
          void hydrateRuntimeEnvironmentStatuses()
          void syncSshConfigTargetsPassively()
          recordFeatureInteraction('ssh')
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          className="inline-flex shrink-0 items-center gap-1.5 cursor-pointer rounded px-1 py-0.5 text-muted-foreground hover:bg-accent/70"
          aria-label={t(
            'auto.components.status.bar.SshStatusSegment.fdc57e9970',
            'Remote host connection status'
          )}
        >
          <Server className="size-3" />
          <span className="text-2xs tabular-nums">{connectedHostCount}</span>
        </button>
      </DropdownMenuTrigger>
      {menuRows ? (
        <DropdownMenuContent
          side="top"
          align="start"
          sideOffset={8}
          className="w-[min(20rem,calc(100vw-1rem))]"
          onCloseAutoFocus={(event) => {
            // Why: the host search takes focus as the menu closes; the trigger must not take it back.
            if (findOpen) {
              event.preventDefault()
            }
          }}
        >
          <div className="px-2 pt-1.5 pb-1 text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
            {t('auto.components.status.bar.SshStatusSegment.6e8a9a4242', 'Remote Hosts')}
          </div>
          {menuRows.connectedRuntimeHosts.map((host) => (
            <React.Fragment key={host.id}>
              <RuntimeHostStatusRow
                label={host.label}
                state={host.state}
                detail={runtimeHostConnectionDetail(host.remoteControl, t)}
                diagnostics={host.remoteControl}
                blocked={host.blocked}
                onConnect={() => connectRuntimeHost(host.id)}
                onDisconnect={() => disconnectRuntimeHost(host.id)}
                onRecover={() => openRecovery(host)}
              />
              {host.sshTargetId ? (
                <RemoteRunnerHealthCard
                  sshTargetId={host.sshTargetId}
                  environmentId={host.id}
                  open={menuOpen}
                />
              ) : null}
            </React.Fragment>
          ))}
          {menuRows.connectedTargets.map((target) => (
            <React.Fragment key={target.id}>
              <SshTargetStatusRow
                targetId={target.id}
                label={target.label}
                status={target.status}
              />
              {target.status === 'connected' ? (
                <RemoteRunnerHealthCard
                  sshTargetId={target.id}
                  environmentId={null}
                  open={menuOpen}
                />
              ) : null}
            </React.Fragment>
          ))}
          {menuRows.inactiveRuntimeHosts.map((host) => (
            <RuntimeHostStatusRow
              key={host.id}
              label={host.label}
              state={host.state}
              detail={runtimeHostConnectionDetail(host.remoteControl, t)}
              diagnostics={host.remoteControl}
              blocked={host.blocked}
              onConnect={() => connectRuntimeHost(host.id)}
              onDisconnect={() => disconnectRuntimeHost(host.id)}
              onRecover={() => openRecovery(host)}
            />
          ))}
          {menuRows.disconnectedTargets.map((target) => (
            <SshTargetStatusRow
              key={target.id}
              targetId={target.id}
              label={target.label}
              status={target.status}
            />
          ))}
          {menuRows.hiddenIdleCount > 0 ? (
            // Why a search and not a Settings link: web clients connect hosts here but have no SSH pane.
            <DropdownMenuItem onSelect={() => setFindOpen(true)}>
              {moreSshHostsLabel(menuRows.hiddenIdleCount, t)}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              recordFeatureInteraction('ssh')
              openSettingsTarget({ pane: 'servers', repoId: null })
              setActiveView('settings')
            }}
          >
            {t('auto.components.status.bar.SshStatusSegment.3ad70e0365', 'Manage Remote Hosts…')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      ) : null}
      {hasOpenedFind ? (
        <SshHostFindPopover
          open={findOpen}
          onOpenChange={setFindOpen}
          targets={targets}
          anchorRef={triggerRef}
        />
      ) : null}
      {repairTarget && (
        <RuntimeRepairDialog
          open
          onOpenChange={(open) => !open && setRepairTarget(null)}
          environmentId={repairTarget.id}
          name={repairTarget.label}
        />
      )}
    </DropdownMenu>
  )
})
