import { create } from 'zustand'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { wslHostStatusDetailMessage } from '@/runtime/hosts/wsl/wsl-host-failure-text'
import type { WslHostStatus } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

export type WslHostToSetAside = { environmentId: string; distro: string }

/** Own store, not activeModal: rows, panes, chats and toasts open it, and no other modal may evict it. */
export const useWslHostSetAsideDialogTarget = create<{ host: WslHostToSetAside | null }>(() => ({
  host: null
}))

export function openWslHostSetAsideDialog(host: WslHostToSetAside): void {
  useWslHostSetAsideDialogTarget.setState({ host })
}

export function closeWslHostSetAsideDialog(): void {
  useWslHostSetAsideDialogTarget.setState({ host: null })
}

/** The host failed only because Orca couldn't tell whether an earlier server there has stopped. */
export function hasLeftoverServerFiles(status: WslHostStatus | undefined): boolean {
  return (
    status?.state === 'failed' &&
    status.leftoverServerFiles === true &&
    status.removalPending !== true
  )
}

export function selectWslHostToSetAside(
  state: Pick<AppState, 'wslHostStatuses'>,
  environmentId: string | null | undefined
): string | null {
  const status = environmentId ? state.wslHostStatuses[environmentId] : undefined
  return status && hasLeftoverServerFiles(status) ? status.distro : null
}

/** The distro whose old server files the user may set aside; null for any other host. */
export function useWslHostToSetAside(environmentId: string | null | undefined): string | null {
  return useAppStoreEntry('wslHostStatuses', environmentId ?? null, (status) =>
    status && hasLeftoverServerFiles(status) ? status.distro : null
  )
}

/** Null once connected, else why not, in words the user can act on. */
export async function setAsideLeftoversAndConnect(environmentId: string): Promise<string | null> {
  try {
    await window.api.runtimeEnvironments.wslHosts?.connect({
      environmentId,
      setAsideLeftovers: true,
      withdrawPendingRemoval: false
    })
    // Why lazy: terminal creation imports this module's callers, and most never connect a host here.
    const { connectRuntimeHostAndReloadProjects } =
      await import('@/runtime/hosts/connections/runtime-environment-explicit-connect')
    if (!(await connectRuntimeHostAndReloadProjects(environmentId, null))) {
      return translate(
        'auto.components.status.bar.SshStatusSegment.runtime_connect_unavailable',
        'Remote host is not reachable'
      )
    }
  } catch (error) {
    const status = useAppStore.getState().wslHostStatuses[environmentId]
    const coded = status?.state === 'failed' && status.detailCode
    return (
      (coded ? wslHostStatusDetailMessage(status) : null) ??
      readIpcErrorDetail(error) ??
      String(error)
    )
  }
  return null
}
