import { isPowerShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import type { SubprocessHandle } from './session-subprocess-handle'

export type PowerShellPromptRepaintDeps = {
  subprocess: Pick<SubprocessHandle, 'getForegroundProcess' | 'write'>
  isGatingWrites: boolean
  isCursorOnEmptyPromptLine(): boolean
}

/** Ctrl+L fixes PSReadLine’s cached row after a ConPTY clear; send only to an empty PowerShell prompt. */
export function nudgePowerShellPromptRepaint(deps: PowerShellPromptRepaintDeps): boolean {
  if (process.platform !== 'win32') {
    return false
  }
  // Skip before readiness: a queued repaint could arrive after the checked prompt state changes.
  if (deps.isGatingWrites) {
    return false
  }
  if (!isPowerShellProcess(deps.subprocess.getForegroundProcess())) {
    return false
  }
  if (!deps.isCursorOnEmptyPromptLine()) {
    return false
  }
  deps.subprocess.write('\x0c')
  return true
}
