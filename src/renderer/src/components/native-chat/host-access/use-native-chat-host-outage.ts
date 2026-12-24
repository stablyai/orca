import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useNativeChatPaneLifetimeEffect } from '../pane/ownership/native-chat-pane-lifetime'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { runtimeHostContactFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  isRemovedRelayedWslHost,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

import { NativeChatHostOutageContext } from './native-chat-host-outage-owner'
import {
  nativeChatHostOutageKind,
  readNativeChatHostOutage,
  retainNativeChatHostOutage,
  subscribeNativeChatHostOutage,
  type NativeChatHostOutage
} from './native-chat-host-outage-latch'
export {
  nativeChatHostOutageKind,
  NATIVE_CHAT_HOST_RECONNECTING_GRACE_MS
} from './native-chat-host-outage-latch'
export type {
  NativeChatHostOutage,
  NativeChatHostOutageKind
} from './native-chat-host-outage-latch'

/** Use host connection state; the chat stream cannot establish host availability. */
export function useNativeChatHostOutage(
  target: RuntimeClientTarget | null
): NativeChatHostOutage | null {
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const kind = useRuntimeHostStatusSelector(environmentId, (entry) =>
    environmentId === null
      ? null
      : nativeChatHostOutageKind(runtimeHostConnectionStateForEntry(entry))
  )
  const refused = useRuntimeHostStatusSelector(environmentId, (entry) => {
    return entry?.snapshot
      ? runtimeHostContactFromSnapshot(entry.snapshot, entry.status).verdict === 'refused'
      : false
  })
  const stoppedDistro = useAppStoreKey('wslHostStatuses', (wslHostStatuses) => {
    const wsl = environmentId === null ? undefined : wslHostStatuses[environmentId]
    return wsl?.state === 'distro-stopped' ? wsl.distro : null
  })
  // Its status goes with it, which alone reads as a host still being checked.
  const readRemoved = useCallback(() => isRemovedRelayedWslHost(environmentId), [environmentId])
  const removed = useSyncExternalStore(subscribeRelayedWslHosts, readRemoved, readRemoved)
  const hostLabel = useAppStore((s) =>
    environmentId === null
      ? null
      : selectExecutionHostDisplayLabel(s, toRuntimeExecutionHostId(environmentId))
  )
  const hasOwner = useContext(NativeChatHostOutageContext)
  useNativeChatPaneLifetimeEffect(
    useCallback(
      () =>
        hasOwner || environmentId === null ? undefined : retainNativeChatHostOutage(environmentId),
      [environmentId, hasOwner]
    )
  )
  const subscribe = useCallback(
    (listener: () => void) =>
      environmentId === null ? () => {} : subscribeNativeChatHostOutage(environmentId, listener),
    [environmentId]
  )
  const read = useCallback(() => readNativeChatHostOutage(environmentId), [environmentId])
  const earned = useSyncExternalStore(subscribe, read, read)
  const earnedHere = earned?.environmentId === environmentId ? earned.kind : null
  const shown = removed || kind === 'offline' ? 'offline' : kind === null ? null : earnedHere
  return useMemo(() => {
    if (environmentId === null) {
      return null
    }
    // The host's own verdict outranks a transport guess: a plain reconnect can't boot the distro.
    if (stoppedDistro !== null) {
      return { kind: 'stopped', environmentId, hostLabel: stoppedDistro, canReconnect: true }
    }
    return shown === null || hostLabel === null
      ? null
      : {
          kind: shown,
          environmentId,
          hostLabel,
          canReconnect: shown === 'offline' && !refused && !removed
        }
  }, [environmentId, hostLabel, refused, removed, shown, stoppedDistro])
}
