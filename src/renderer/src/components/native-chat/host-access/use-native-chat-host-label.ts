import { useAppStore } from '@/store/index'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** The chat host's display name; null on this device, whose login needs no host name (#66414). */
export function useNativeChatHostLabel(target: RuntimeClientTarget): string | null {
  return useAppStore((s) =>
    target.kind === 'environment'
      ? selectExecutionHostDisplayLabel(s, toRuntimeExecutionHostId(target.environmentId))
      : null
  )
}
