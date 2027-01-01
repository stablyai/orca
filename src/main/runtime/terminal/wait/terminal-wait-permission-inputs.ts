import { getDisplayPromptLifecycle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { AgentPromptLifecycles } from '../input/agent-prompt-lifecycles'
import type { TerminalInputDeps } from '../input/terminal-input-contract'
import type { TerminalWaitPermissionInputs } from './interactive-wait-evidence'

export type ReadTerminalWaitPermissionInputs = (
  handle: string,
  ptyId: string,
  waitTextOverride?: string
) => TerminalWaitPermissionInputs

/** Reads title and lifecycle under one display clear: mixing the two views can hide a later dialog. */
export function createTerminalWaitPermissionInputs(
  { records, agents }: Pick<TerminalInputDeps, 'records' | 'agents'>,
  lifecycles: AgentPromptLifecycles
): ReadTerminalWaitPermissionInputs {
  return (handle, ptyId, waitTextOverride) => {
    const clear = records.terminalTitles.displayClear(ptyId)
    const snapshot = agents.terminalAgentStatus.getSnapshot(handle, ptyId, clear)
    return {
      terminal:
        waitTextOverride === undefined ? snapshot : { ...snapshot, waitText: waitTextOverride },
      lifecycle: getDisplayPromptLifecycle(lifecycles.get(ptyId), clear)
    }
  }
}
