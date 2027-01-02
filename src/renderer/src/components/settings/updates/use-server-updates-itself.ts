import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

const updatesItself = (entry: RuntimeEnvironmentStatus | undefined): boolean => {
  const support = entry?.status?.remoteUpdateSupport
  // An installed app serving as a host takes updates too, but never starts one by itself.
  return support?.automatic === true && support.distribution?.kind === 'server'
}

/** Whether `target` is a server that can restart itself onto an update. */
export function useServerUpdatesItself(target: RuntimeClientTarget | undefined): boolean {
  return useRuntimeHostStatusSelector(
    target?.kind === 'environment' ? target.environmentId : null,
    updatesItself
  )
}
