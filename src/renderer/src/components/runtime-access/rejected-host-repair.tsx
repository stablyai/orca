import React, { useCallback, useState } from 'react'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { runtimePairingRepairRoute } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { RuntimeRepairDialog } from './RuntimeRepairDialog'

/** The current host status says this computer was refused, not that the host is offline. */
export function isHostAccessRevoked(entry: RuntimeEnvironmentStatus | undefined): boolean {
  const snapshot = entry?.snapshot
  return (
    snapshot?.verification === 'blocked' &&
    !snapshot.retired &&
    snapshot.blockedReason === 'access-revoked'
  )
}

export function rejectedHostMessage(name: string, t: Translate = translate): string {
  return t(
    'auto.components.runtimeAccess.rejectedHost.message',
    '{{name}} no longer accepts this computer. Re-pair to continue.',
    { name }
  )
}

export type FailedSetupRepair = {
  /** rejected: offer Re-pair. repaired: offer Retry again. null: the failure is not a refusal. */
  state: 'rejected' | 'repaired' | null
  message: string | null
  openRepair: () => void
  dialog: React.ReactNode
}

/** A failed setup whose host refused this computer offers Re-pair; after it, Retry, never an automatic replay. */
export function useFailedSetupRepair(
  hostId: string | null | undefined,
  failed: boolean,
  t: Translate
): FailedSetupRepair {
  const parsed = hostId ? parseExecutionHostId(hostId) : null
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const environment = useAppStore((s) =>
    environmentId
      ? (s.runtimeEnvironments.find((entry) => entry.id === environmentId) ?? null)
      : null
  )
  const revoked = useRuntimeHostStatusSelector(environmentId, isHostAccessRevoked)
  const [open, setOpen] = useState(false)
  const [repaired, setRepaired] = useState(false)
  const openRepair = useCallback(() => setOpen(true), [])
  // A retry ends this failure; a later refusal offers Re-pair again.
  if (repaired && !failed) {
    setRepaired(false)
  }
  if (!environment || runtimePairingRepairRoute(environment) !== 'access-link') {
    return { state: null, message: null, openRepair, dialog: null }
  }
  const state = !failed ? null : repaired ? 'repaired' : revoked ? 'rejected' : null
  return {
    state,
    message:
      state === 'repaired'
        ? t('auto.components.runtimeAccess.rejectedHost.repaired', 'Re-paired with {{name}}.', {
            name: environment.name
          })
        : state === 'rejected'
          ? rejectedHostMessage(environment.name, t)
          : null,
    openRepair,
    dialog: (
      <RuntimeRepairDialog
        open={open}
        onOpenChange={setOpen}
        environmentId={environment.id}
        name={environment.name}
        onRepaired={() => setRepaired(true)}
      />
    )
  }
}
