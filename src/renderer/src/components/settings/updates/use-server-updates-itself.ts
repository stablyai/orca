import { canServerUpdateItself } from '#shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

const updatesItself = (entry: RuntimeEnvironmentStatus | undefined): boolean =>
  canServerUpdateItself(entry?.status?.remoteUpdateSupport)

/** Whether `target` is a server that can restart itself onto an update. */
export function useServerUpdatesItself(target: RuntimeClientTarget | undefined): boolean {
  return useRuntimeHostStatusSelector(
    target?.kind === 'environment' ? target.environmentId : null,
    updatesItself
  )
}
