import {
  GENERIC_PROCESS_NAME_AGENTS,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import type { AgentMailDeps } from './agent-mail-contract'

/** Whether a terminal's foreground process is an agent that takes a framed prompt; notes that agent if so. */
export async function isRunningSettledPromptAgent(
  { records, ptyHost, agents, input }: AgentMailDeps,
  handle: string
): Promise<boolean> {
  try {
    const { pty } = records.getTerminalPtyForHandle(handle)
    const { ptyId } = pty
    if (!ptyHost.ptyController) {
      return false
    }
    let foregroundProcess = await ptyHost.ptyController.getForegroundProcess(ptyId)
    let agent = recognizeAgentProcess(foregroundProcess)?.agent
    // Confirm unfamiliar foreground names (macOS Claude p_comm can be 2.1.258) before downgrading atomic paste to truncating unframed chunks.
    if (agent === undefined && ptyHost.ptyController.confirmForegroundProcess) {
      foregroundProcess = await ptyHost.ptyController.confirmForegroundProcess(ptyId)
      agent = recognizeAgentProcess(foregroundProcess)?.agent
    }
    // Why every agent: unframed keystrokes can open Pi's `#` completion or answer a trust menu; Dispatch already frames them all.
    // A generic process name alone could be an ordinary tool; agents with executable probes verify inside terminalAgentPresence.
    const proof =
      agent && GENERIC_PROCESS_NAME_AGENTS.has(agent) && !requiresVerifiedForegroundAgent(agent)
        ? null
        : foregroundProcess
    const presence = { retryForegroundWrappers: false, foregroundProcess: proof }
    if (agent === undefined || !(await agents.isTerminalRunningAgent(handle, presence))) {
      return false
    }
    pty.foregroundAgent = agent
    input.releaseScreenIdle(ptyId, agent)
    return true
  } catch {
    return false
  }
}
