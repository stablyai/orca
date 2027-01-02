import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { selectExecutionHostDisplayLabel } from './execution-host-display-label'

/** What the person calls the computer a target runs on; this one by the name others see. */
export async function readComputerName(target: RuntimeClientTarget): Promise<string> {
  const name =
    target.kind === 'local'
      ? (await window.api.runtime.getStatus()).machineName
      : selectExecutionHostDisplayLabel(
          useAppStore.getState(),
          executionHostIdForStructuredTarget(target)
        )
  return name?.trim() || 'Orca'
}
