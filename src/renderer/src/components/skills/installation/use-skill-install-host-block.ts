import { useMemo } from 'react'
import { selectWslHostEnvironmentUnavailableReason } from '@/runtime/hosts/wsl/wsl-host-connect-gate'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { isNeverAskedRuntimeHostEntry } from '@/runtime/hosts/connections/runtime-host-mark-state'
import {
  isUnansweredRuntimeHostEntry,
  wslHostStatusForDisplay
} from '@/runtime/hosts/wsl/wsl-host-row-status'
import { hasLeftoverServerFiles } from '@/runtime/hosts/wsl/wsl-host-set-aside'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'

export type SkillInstallHostBlockReason =
  | 'server-files-missing'
  | 'turned-off'
  | 'removal-pending'
  | 'leftover-server-files'
  | 'connecting'
  | 'stopped'
  | 'failed'
  | 'unverifiable'
  | 'not-connected'

export type SkillInstallHostBlock = {
  environmentId: string
  distro: string
  reason: SkillInstallHostBlockReason
  status: WslHostStatus | undefined
}

type HostContact = 'lost' | 'disconnected' | 'reconnecting' | null

/** The user's Disconnect leaves the WSL status alone; only the runtime status shows it. */
function hostContact(entry: RuntimeEnvironmentStatus | undefined): HostContact {
  if (entry?.snapshot?.retired) {
    return 'disconnected'
  }
  const state = runtimeHostConnectionStateForEntry(entry)
  if (state === 'reconnecting') {
    return 'reconnecting'
  }
  return state === 'disconnected' && !isNeverAskedRuntimeHostEntry(entry) ? 'lost' : null
}

function blockReason(
  status: WslHostStatus | undefined,
  contact: HostContact
): SkillInstallHostBlockReason | null {
  if (status?.removalPending) {
    return 'removal-pending'
  }
  switch (status?.state) {
    case 'connecting':
    case 'reconnecting':
      return 'connecting'
    case 'distro-stopped':
      return 'stopped'
    case 'failed':
      return hasLeftoverServerFiles(status) ? 'leftover-server-files' : 'failed'
    case 'unverifiable':
      return contact === 'disconnected' ? 'not-connected' : 'unverifiable'
    case 'idle':
      // The Install click wakes it, unless the user disconnected it.
      return contact === 'disconnected' ? 'not-connected' : null
    case 'ready':
      return contact === 'reconnecting' ? 'connecting' : contact ? 'not-connected' : null
    case 'closed':
    case undefined:
      return 'not-connected'
  }
}

/** Why the chosen WSL host can't take an install now; null when it can, or for any other machine. */
export function useSkillInstallHostBlock(environmentId: string): SkillInstallHostBlock | null {
  const distro = useAppStoreFields(['runtimeEnvironments'], ({ runtimeEnvironments }) => {
    const host = runtimeEnvironments.find((entry) => entry.id === environmentId)
    return host && isWslHostRuntimeEnvironment(host) ? host.orcadDeployment.distro : null
  })
  const unavailable = useAppStoreFields(
    ['settings', 'runtimeEnvironments', 'wslHostServerFiles', 'wslBridgeOffline'],
    selectWslHostEnvironmentUnavailableReason
  )
  const raw = useAppStoreEntry('wslHostStatuses', environmentId)
  const unanswered = useRuntimeHostStatusSelector(environmentId, isUnansweredRuntimeHostEntry)
  const contact = useRuntimeHostStatusSelector(environmentId, hostContact)
  return useMemo(() => {
    if (distro === null) {
      return null
    }
    const status = wslHostStatusForDisplay(raw, unanswered)
    const reason = unavailable ?? blockReason(status, contact)
    return reason && { environmentId, distro, reason, status }
  }, [contact, distro, environmentId, raw, unanswered, unavailable])
}
