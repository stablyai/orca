import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundProcess,
  isAgentForegroundWrapperProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'

/** Fresh positive proof that `agent` owns the PTY foreground; wrappers count only for unverified agents. */
export async function agentHoldsPty(
  ptyId: string,
  agent: TuiAgent,
  acceptWrapper: boolean
): Promise<boolean> {
  try {
    const process = await inspectRuntimeTerminalProcess(ptyId)
    const foreground = process.foregroundProcess?.toLowerCase() ?? ''
    // Wrapped agents may expose only python/node comm locally or over SSH; require a known wrapper plus a live non-shell child.
    return (
      isAgentForegroundProcess(foreground, agent, process) ||
      (acceptWrapper &&
        !requiresVerifiedForegroundAgent(agent) &&
        isAgentForegroundWrapperProcess(foreground) &&
        !isShellProcess(foreground) &&
        process.hasChildProcesses === true)
    )
  } catch {
    // Transient PTY inspection failures prove nothing.
    return false
  }
}
