import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import { isAgentForegroundProcess } from '../../../../shared/agent-status/process/agent-process-recognition'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeStartupReadinessHost } from './runtime-worktree-startup-readiness'

export async function waitForWorktreeStartupFollowup(
  host: WorktreeStartupReadinessHost,
  handle: string,
  agent: TuiAgent,
  signal?: AbortSignal
): Promise<string | null> {
  const ptyId = host.getPtyId(handle)
  if (!ptyId) {
    return null
  }
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    if (signal?.aborted) {
      return null
    }
    try {
      const foregroundProcess = await host.getForegroundProcess(ptyId)
      if (
        isAgentForegroundProcess(foregroundProcess, agent) ||
        (attempt >= 4 &&
          !isShellProcess(foregroundProcess ?? '') &&
          ((await host.hasChildProcesses?.(ptyId).catch(() => false)) ?? false))
      ) {
        return ptyId
      }
    } catch {
      // Ignore transient PTY inspection failures and keep polling.
    }
  }
  return null
}
