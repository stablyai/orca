import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import {
  isAgentForegroundProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { verifiedProcessKeyFor } from '#shared/terminal/pty/lifecycle/terminal-foreground-observation'
import {
  readConsistentForegroundEvidence,
  type ForegroundProcessInspection
} from '../../terminal/wait/launched-agent-foreground-owner'

export type WorktreeStartupFollowupHost = {
  getPtyId: (handle: string) => string | null
  getForegroundProcess: (ptyId: string) => Promise<string | null>
  inspectProcess?: (ptyId: string) => Promise<ForegroundProcessInspection>
  hasChildProcesses?: (ptyId: string) => Promise<boolean>
}

export async function waitForWorktreeStartupFollowup(
  host: WorktreeStartupFollowupHost,
  handle: string,
  agent: TuiAgent,
  signal?: AbortSignal,
  proof?: { verifiedProcessKey?: string }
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
      const evidence = readConsistentForegroundEvidence(inspected)
      const foregroundProcess = inspected
        ? inspected.foregroundProcess
        : await host.getForegroundProcess(ptyId)
      const matched =
        isAgentForegroundProcess(foregroundProcess, agent, {
          verifiedForegroundAgent: evidence.verifiedForegroundAgent
        }) ||
        (attempt >= 4 &&
          !verifyForeground &&
          !isShellProcess(foregroundProcess ?? '') &&
          ((await host.hasChildProcesses?.(ptyId).catch(() => false)) ?? false))
      if (matched) {
        if (proof) {
          proof.verifiedProcessKey = verifyForeground
            ? verifiedProcessKeyFor(evidence, agent)
            : undefined
        }
        return ptyId
      }
    } catch {
      // Ignore transient PTY inspection failures and keep polling.
    }
  }
  return null
}
