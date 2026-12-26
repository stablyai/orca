import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { terminalQuickCommandAgentPromptMaxLength } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-prompt-limit'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'

/** An older host's agent-prompt character cap, read from its live status; `null` for none. */
export function getTerminalQuickCommandHostPromptMaxLength(
  statuses: RuntimeStatuses,
  hostId: ExecutionHostId
): number | null {
  const parsed = parseExecutionHostId(hostId)
  if (!parsed || parsed.kind !== 'runtime') {
    return null
  }
  return terminalQuickCommandAgentPromptMaxLength(
    lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, parsed.environmentId))?.capabilities
  )
}
