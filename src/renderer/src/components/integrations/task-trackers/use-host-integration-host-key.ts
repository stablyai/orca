import { useState, useSyncExternalStore } from 'react'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'

const LOCAL_HOST_KEY = 'local'

export function useHostIntegrationHostKey(args: {
  environmentId: string | null
  refreshOnReconnect: boolean
  currentReadFailed: boolean
}): {
  pairingRevision: number | undefined
  connectionEpoch: string | undefined
  baseHostKey: string
  hostKey: string
  hostConnected: boolean
  contactLost: boolean
} {
  const { environmentId, refreshOnReconnect, currentReadFailed } = args
  const readPairingRevision = () =>
    environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined
  // Include pairing revision in hostKey so a same-id re-pair drops stale rows, closes dialogs, and re-reads.
  const pairingRevision = useSyncExternalStore(
    onRuntimeEnvironmentRevisionsPublished,
    readPairingRevision,
    readPairingRevision
  )
  const connectionEpoch = useRuntimeHostStatusSelector(
    refreshOnReconnect ? environmentId : null,
    (entry) =>
      entry?.connectionGeneration || entry?.hostContactEpoch
        ? `${entry.connectionGeneration ?? 0}:${entry.hostContactEpoch ?? 0}`
        : undefined
  )
  const hostConnected = useRuntimeHostStatusSelector(environmentId, (entry) =>
    environmentId ? isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry)) : true
  )
  const baseHostKey = environmentId
    ? `${environmentId}@${pairingRevision ?? ''}${connectionEpoch ? `/${connectionEpoch}` : ''}`
    : LOCAL_HOST_KEY
  // Losing contact hides the previous answer; regaining contact re-reads only after a lost connection or failed read.
  const [contact, setContact] = useState({
    baseHostKey,
    connected: hostConnected,
    lost: false,
    regained: 0
  })
  if (contact.baseHostKey !== baseHostKey) {
    setContact({ baseHostKey, connected: hostConnected, lost: false, regained: 0 })
  } else if (contact.connected !== hostConnected) {
    const shouldReread =
      hostConnected && (currentReadFailed || (refreshOnReconnect && contact.lost))
    setContact({
      baseHostKey,
      connected: hostConnected,
      lost: !hostConnected,
      regained: contact.regained + (shouldReread ? 1 : 0)
    })
  }
  const hostKey =
    environmentId && contact.regained > 0 ? `${baseHostKey}#r${contact.regained}` : baseHostKey
  return {
    pairingRevision,
    connectionEpoch,
    baseHostKey,
    hostKey,
    hostConnected,
    contactLost: contact.lost
  }
}
