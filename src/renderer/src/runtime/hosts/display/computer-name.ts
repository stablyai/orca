import { useAppStore } from '@/store'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { selectExecutionHostDisplayLabel } from './execution-host-display-label'

/** A computer's name as the other one will show it, so never "this computer". */
export async function readComputerName(target: RuntimeClientTarget): Promise<string> {
  const saved =
    target.kind === 'local'
      ? (await window.api.runtime.getStatus().catch(() => null))?.machineName
      : selectExecutionHostDisplayLabel(
          useAppStore.getState(),
          executionHostIdForStructuredTarget(target)
        )
  return saved?.trim() || 'Orca'
}
