import { useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from './execution-host-display-label'

export function useRuntimeHostLabel(environmentId: string | null): string | null {
  const t = useTranslate()
  const hostId = environmentId === null ? null : toRuntimeExecutionHostId(environmentId)
  const relayedHost = useSyncExternalStore(subscribeRelayedWslHosts, () => relayedWslHostOf(hostId))
  return useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    // The label reads the relayed hosts' list outside the store.
    recomputeOn([relayedHost], () =>
      hostId === null ? null : selectExecutionHostDisplayLabel(state, hostId, { t })
    )
  )
}
