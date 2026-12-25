import { useSyncExternalStore } from 'react'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isRuntimeHostContactRevoked } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  getExecutionHostLabel,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

type BrowseWebHost = Readonly<{ id: ExecutionHostId; label: string; revision: number }>

export function readAiVaultBrowseWebHost(): BrowseWebHost | null {
  // A history view observes the loaded pairing only; it must not restore or dial a host.
  const pair = getActiveWebEnvironmentOrNull('loaded')
  if (!pair) {
    return null
  }
  const revision = pair.pairingRevision ?? pair.createdAt
  const status = readRuntimeHostStatusEntry(pair.id)
  if (status?.snapshot?.pairingRevision === revision && isRuntimeHostContactRevoked(status)) {
    return null
  }
  const id = toRuntimeExecutionHostId(pair.id)
  return { id, label: pair.name.trim() || getExecutionHostLabel(id), revision }
}

function subscribe(listener: () => void): () => void {
  const stopCatalog = subscribeAppStoreKeys(['runtimeEnvironments'], listener)
  const stopStatus = appRuntimeStatusSubscriptions().subscribeStatuses(listener)
  const stopBridge = window.api.runtimeEnvironments?.onStatusChanged?.(listener)
  return () => {
    stopBridge?.()
    stopStatus()
    stopCatalog()
  }
}
const pausedSubscribe = () => () => {}
const noHost = () => null

// Cache the public projection outside React so external-store snapshots retain identity.
let previousBrowseHost: BrowseWebHost | null = null

function readBrowseSnapshot(): BrowseWebHost | null {
  const next = readAiVaultBrowseWebHost()
  if (
    next?.id !== previousBrowseHost?.id ||
    next?.revision !== previousBrowseHost?.revision ||
    next?.label !== previousBrowseHost?.label
  ) {
    previousBrowseHost = next
  }
  return previousBrowseHost
}

export function useAiVaultBrowseWebHost(enabled: boolean): BrowseWebHost | null {
  return useSyncExternalStore(
    enabled ? subscribe : pausedSubscribe,
    enabled ? readBrowseSnapshot : noHost,
    noHost
  )
}
