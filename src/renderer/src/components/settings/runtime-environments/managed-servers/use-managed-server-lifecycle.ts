import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  orcadUpdateAnywayConfirmation,
  ORCAD_RECOVERY_CHANGED_STATE_CODE,
  type OrcadManagedPastLiveTerminals,
  type OrcadManagedRuntimeStatus
} from '../../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import { useMountedRef } from '@/hooks/useMountedRef'
import { managedServerOutcomeLabel } from './managed-server-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import type { RuntimeHostConnectionState } from '../../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'

/** Update anyway's consent plus the counted terminals its strip names. */
type HeldUpdate = OrcadManagedPastLiveTerminals & { liveTerminals?: number }

// The shared host verdict the row's dot reads; a change to connected or runtime-unavailable re-asks the managed status.
const selectHostConnectionState = (
  entry: RuntimeEnvironmentStatus | undefined
): RuntimeHostConnectionState => runtimeHostConnectionStateForEntry(entry)

export type ManagedServerAction =
  | 'update'
  | 'forceUpdate'
  | 'rollback'
  | 'recover'
  | 'restoreSnapshot'
  | 'stop'
  | 'cancelStop'
  | 'forget'

export type ManagedServerLifecycle = {
  status: OrcadManagedRuntimeStatus | null
  statusError: string | null
  recovery: OrcadManagedRuntimeStatus['recovery']
  busy: ManagedServerAction | 'status' | null
  confirmingStop: boolean
  confirmingForget: boolean
  confirmingRestore: boolean
  /** An Update deferred only by running or uncounted terminals, which Update anyway restarts past. */
  confirmingForceUpdate: HeldUpdate | null
  setConfirmingForceUpdate: (value: HeldUpdate | null) => void
  setConfirmingStop: (value: boolean) => void
  setConfirmingForget: (value: boolean) => void
  setConfirmingRestore: (value: boolean) => void
  loadStatus: () => Promise<{ joined: boolean }>
  run: (action: ManagedServerAction) => Promise<void>
}

function outcomeMessage(result: Parameters<typeof managedServerOutcomeLabel>[0]): string | null {
  return result.outcome === 'deferred' ||
    result.outcome === 'refused' ||
    result.outcome === 'failed'
    ? managedServerOutcomeLabel(result)
    : null
}

export function useManagedServerLifecycle({
  api,
  environment,
  onChanged
}: {
  api: ManagedOrcadPreloadApi
  environment: Pick<PublicKnownRuntimeEnvironment, 'id'>
  onChanged: () => void
}): ManagedServerLifecycle {
  const mountedRef = useMountedRef()
  const [status, setStatus] = useState<OrcadManagedRuntimeStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [busy, setBusy] = useState<ManagedServerAction | 'status' | null>(null)
  const statusReadId = useRef(0)
  const latestStatusRead = useRef<Promise<void>>(Promise.resolve())
  const foregroundLoad = useRef<Promise<void> | null>(null)
  const [confirmingStop, setStopConfirmation] = useState(false)
  const [confirmingForget, setForgetConfirmation] = useState(false)
  const [confirmingRestore, setRestoreConfirmation] = useState(false)
  const [forceUpdateRequest, setForceUpdateRequest] = useState<HeldUpdate | null>(null)
  // Why one choke point: the row shows one confirmation, so opening any closes the rest.
  const openConfirmation = (
    open: 'stop' | 'forget' | 'restore' | 'forceUpdate' | null,
    forceUpdate: HeldUpdate | null = null
  ): void => {
    setStopConfirmation(open === 'stop')
    setForgetConfirmation(open === 'forget')
    setRestoreConfirmation(open === 'restore')
    setForceUpdateRequest(open === 'forceUpdate' ? forceUpdate : null)
  }
  const setConfirmingStop = (value: boolean): void => openConfirmation(value ? 'stop' : null)
  const setConfirmingForget = (value: boolean): void => openConfirmation(value ? 'forget' : null)
  const setConfirmingRestore = (value: boolean): void => openConfirmation(value ? 'restore' : null)
  const setConfirmingForceUpdate = (value: HeldUpdate | null): void =>
    openConfirmation(value ? 'forceUpdate' : null, value)
  // Why derived: another desktop's activation, a stop or a migration voids the confirmation.
  const confirmingForceUpdate =
    forceUpdateRequest &&
    status &&
    status.activeVersion === forceUpdateRequest.incumbentVersion &&
    !status.recovery &&
    !status.migration
      ? forceUpdateRequest
      : null

  const readStatus = useCallback(
    async (options?: { terminalCensus?: false }): Promise<boolean> => {
      // Only the latest read may publish: an older reconnect read must not clear a newer Refresh's error.
      const readId = ++statusReadId.current
      const read = (async (): Promise<boolean> => {
        try {
          const next = await api.getStatus({ selector: environment.id, ...options })
          if (!mountedRef.current || readId !== statusReadId.current) {
            return false
          }
          // A passive read skips the census; keep the last answered count only for the same activation, else show unknown.
          setStatus((previous) =>
            options?.terminalCensus === false &&
            previous &&
            previous.activeVersion === next.activeVersion
              ? { ...next, terminals: previous.terminals }
              : next
          )
          setStatusError(null)
          return true
        } catch (error) {
          if (!mountedRef.current || readId !== statusReadId.current) {
            return false
          }
          setStatusError(readIpcErrorDetail(error) ?? String(error))
          return true
        }
      })()
      latestStatusRead.current = read.then(() => {})
      return read
    },
    [api, environment.id, mountedRef]
  )

  const loadStatus = useCallback(async (): Promise<{ joined: boolean }> => {
    // Coalesce overlapping foreground loads: one owner holds busy until every required full read settles,
    // so a superseding load's cleanup cannot enable the menu while a repeated read is still pending.
    // Claim before joining so a joined caller holds busy until the owner settles; never replace an active action's busy.
    setBusy((current) => current ?? 'status')
    if (foregroundLoad.current) {
      await foregroundLoad.current
      return { joined: true }
    }
    const load = (async () => {
      let published = await readStatus()
      // A superseding read discarded this result; wait for the newest read, then repeat the full read so a
      // passive reconnect cannot leave the foreground census stale.
      while (!published && mountedRef.current) {
        let latest = latestStatusRead.current
        await latest
        while (mountedRef.current && latestStatusRead.current !== latest) {
          latest = latestStatusRead.current
          await latest
        }
        if (!mountedRef.current) {
          break
        }
        published = await readStatus()
      }
    })()
    foregroundLoad.current = load
    try {
      await load
    } finally {
      // Clear the owner before busy so a later caller starts its own load instead of joining a settled one.
      if (foregroundLoad.current === load) {
        foregroundLoad.current = null
      }
      if (mountedRef.current) {
        setBusy((current) => (current === 'status' ? null : current))
      }
    }
    return { joined: false }
  }, [readStatus, mountedRef])

  // A dialog update attempt lands in the store; reload once it settles, whether updated, already current or held.
  const dialogAttemptRunning = useAppStoreKey(
    'remoteServerUpdates',
    (entries) => entries.get(environment.id)?.phase === 'restarting'
  )
  const wasDialogAttemptRunning = useRef(dialogAttemptRunning)
  useEffect(() => {
    void loadStatus()
  }, [loadStatus])
  useEffect(() => {
    if (!dialogAttemptRunning && wasDialogAttemptRunning.current) {
      // Only a joined read may predate the update; request current status once it settles so completion never reuses a pre-update snapshot.
      void (async () => {
        const { joined } = await loadStatus()
        if (joined && mountedRef.current) {
          await loadStatus()
        }
      })()
    }
    wasDialogAttemptRunning.current = dialogAttemptRunning
  }, [loadStatus, dialogAttemptRunning, mountedRef])

  // A reconnect publishes to the shared host status, not to this row; re-ask so an old sign-in error cannot outlive the recovery.
  const hostConnectionState = useRuntimeHostStatusSelector(
    environment.id,
    selectHostConnectionState
  )
  const wasHostConnectionState = useRef(hostConnectionState)
  useEffect(() => {
    const reachable =
      hostConnectionState === 'connected' || hostConnectionState === 'runtime-unavailable'
    if (reachable && hostConnectionState !== wasHostConnectionState.current) {
      // A passive background refresh: no terminal census, so it cannot wake a stopped server, and busy stays with any in-flight action.
      void readStatus({ terminalCensus: false })
    }
    wasHostConnectionState.current = hostConnectionState
  }, [hostConnectionState, readStatus])

  const run = async (action: ManagedServerAction): Promise<void> => {
    const pastLiveTerminals = action === 'forceUpdate' ? confirmingForceUpdate : null
    if (action === 'forceUpdate' && !pastLiveTerminals) {
      return
    }
    // The build the operator saw running; Update anyway is refused if the host moved past it.
    const incumbentVersion = status?.activeVersion ?? null
    setBusy(action)
    try {
      const selector = { selector: environment.id }
      const result =
        action === 'update' || action === 'forceUpdate'
          ? await api.update(
              pastLiveTerminals
                ? {
                    ...selector,
                    pastLiveTerminals: {
                      incumbentVersion: pastLiveTerminals.incumbentVersion,
                      ...(pastLiveTerminals.uncounted ? { uncounted: true as const } : {})
                    }
                  }
                : selector
            )
          : action === 'rollback'
            ? await api.rollback(selector)
            : action === 'recover' || action === 'restoreSnapshot'
              ? await api.recover({
                  ...selector,
                  acceptChangedState: action === 'restoreSnapshot'
                })
              : action === 'stop'
                ? await api.stop(selector)
                : action === 'forget'
                  ? await api.forget(selector)
                  : await api.cancelStop(selector)
      const forceable = action === 'update' ? orcadUpdateAnywayConfirmation(result) : null
      const message = forceable ? null : outcomeMessage(result)
      if (mountedRef.current) {
        if (forceable) {
          setConfirmingForceUpdate({
            incumbentVersion,
            ...(forceable === 'uncounted'
              ? { uncounted: true as const }
              : 'liveTerminals' in result && result.liveTerminals !== undefined
                ? { liveTerminals: result.liveTerminals }
                : {})
          })
        } else if (action === 'update' || action === 'forceUpdate') {
          setConfirmingForceUpdate(null)
        }
      }
      if (message) {
        toast.message(message)
      }
      if (
        mountedRef.current &&
        action === 'recover' &&
        result.outcome === 'refused' &&
        'code' in result &&
        result.code === ORCAD_RECOVERY_CHANGED_STATE_CODE
      ) {
        setConfirmingRestore(true)
      }
      onChanged()
    } catch (error) {
      toast.error(readIpcErrorDetail(error) ?? String(error))
    } finally {
      if (mountedRef.current) {
        setBusy(null)
      }
      // A joined load may predate the action; request a fresh snapshot once it settles so cleanup never keeps pre-action state.
      void (async () => {
        const { joined } = await loadStatus()
        if (joined && mountedRef.current) {
          await loadStatus()
        }
      })()
    }
  }

  return {
    status,
    statusError,
    recovery: status?.recovery ?? null,
    busy,
    confirmingStop,
    confirmingForget,
    confirmingRestore,
    confirmingForceUpdate,
    setConfirmingForceUpdate,
    setConfirmingStop,
    setConfirmingForget,
    setConfirmingRestore,
    loadStatus,
    run
  }
}
