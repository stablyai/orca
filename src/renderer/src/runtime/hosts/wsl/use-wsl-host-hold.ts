import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectConnectingWslDistro, selectStoppedWslDistro } from './wsl-host-stopped-status'

export type WslHostHold = { environmentId: string; distro: string; connecting: boolean }

/** A WSL host that can't answer until its distro is started or its connect finishes; null otherwise. */
export function useWslHostHold(environmentId: string | null): WslHostHold | null {
  const stopped = useAppStoreKey('wslHostStatuses', (wslHostStatuses) =>
    selectStoppedWslDistro({ wslHostStatuses }, environmentId)
  )
  const connecting = useAppStoreKey('wslHostStatuses', (wslHostStatuses) =>
    selectConnectingWslDistro({ wslHostStatuses }, environmentId)
  )
  const distro = stopped ?? connecting
  return useMemo(
    () =>
      environmentId && distro ? { environmentId, distro, connecting: stopped === null } : null,
    [environmentId, distro, stopped]
  )
}
