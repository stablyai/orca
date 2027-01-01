import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useNativeChatPaneLifetimeEffect } from '../pane/ownership/native-chat-pane-lifetime'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { BotOwnerLeft } from '#shared/bots/sharing/bot-share-role'
import { useSharedBotOwnerLeft } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeHostContactFromSnapshot } from '#shared/remote-runtime/host-status/runtime-host-contact'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRemovedRelayedWslHost } from '@/runtime/hosts/connections/use-offline-runtime-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

import { useOrcaAwayGap } from '@/runtime/orca-away/orca-away-status'
import { NativeChatHostOutageContext } from './native-chat-host-outage-owner'
import {
  nativeChatHostOutageKind,
  readNativeChatHostOutage,
  retainNativeChatHostOutage,
  subscribeNativeChatHostOutage,
  type NativeChatHostOutage as HostOutage
} from '@/runtime/native-chat/status/native-chat-host-outage-latch'

/** `orca-away`: this computer's own backend is gone, so no chat answers, whatever its host.
 *  `owner-left`: its agent is no longer shared, for a reason known here. */
export type NativeChatHostOutage =
  | HostOutage
  | { kind: 'orca-away'; hostLabel: string }
  | { kind: 'owner-left'; environmentId: string; hostLabel: string; ownerLeft: BotOwnerLeft }
export const ORCA_AWAY_OUTAGE: NativeChatHostOutage = { kind: 'orca-away', hostLabel: 'Orca' }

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
  const removed = useRemovedRelayedWslHost(environmentId)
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
  const orcaAway = useOrcaAwayGap() !== null && target !== null
  const ownerLeft = useSharedBotOwnerLeft(environmentId)
  return useMemo(() => {
    if (orcaAway) {
      return ORCA_AWAY_OUTAGE
    }
    if (environmentId === null) {
      return null
    }
    if (ownerLeft) {
      return { kind: 'owner-left', environmentId, hostLabel: ownerLeft.bot, ownerLeft }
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
  }, [environmentId, hostLabel, orcaAway, ownerLeft, refused, removed, shown, stoppedDistro])
}
