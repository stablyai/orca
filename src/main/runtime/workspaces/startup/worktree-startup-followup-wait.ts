import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import {
  isAgentForegroundProcess,
  requiresVerifiedForegroundAgent
} from '../../../../shared/agent-status/process/agent-process-recognition'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalProcessInspection } from '../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'

export type WorktreeStartupFollowupHost = {
  getPtyId: (handle: string) => string | null
  getForegroundProcess: (ptyId: string) => Promise<string | null>
  inspectProcess?: (
    ptyId: string
  ) => Promise<Pick<TerminalProcessInspection, 'foregroundProcess' | 'verifiedForegroundAgent'>>
  hasChildProcesses?: (ptyId: string) => Promise<boolean>
}

export async function waitForWorktreeStartupFollowup(
  host: WorktreeStartupFollowupHost,
  handle: string,
  agent: TuiAgent,
  signal?: AbortSignal
): Promise<string | null> {
  const ptyId = host.getPtyId(handle)
  if (!ptyId) {
    return null
  }
  const verifyForeground = requiresVerifiedForegroundAgent(agent)
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    if (signal?.aborted) {
      return null
    }
    try {
      const inspected = verifyForeground ? await host.inspectProcess?.(ptyId) : null
      const foregroundProcess = inspected
        ? inspected.foregroundProcess
        : await host.getForegroundProcess(ptyId)
      if (
        isAgentForegroundProcess(foregroundProcess, agent, inspected ?? undefined) ||
        (attempt >= 4 &&
          !verifyForeground &&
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
