import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import {
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import type { AgentMailDeps } from './agent-mail-contract'
import { settledPromptPresenceOptions } from './routing/settled-prompt-presence'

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
    let observedAgent: TerminalAgent | undefined
    const presence = settledPromptPresenceOptions(agent, foregroundProcess, (observed) => {
      observedAgent = observed
    })
    if (!(await agents.isTerminalRunningAgent(handle, presence))) {
      return false
    }
    const resolvedAgent =
      agent && requiresVerifiedForegroundAgent(agent) ? observedAgent : (agent ?? observedAgent)
    if (!resolvedAgent) {
      return false
    }
    pty.foregroundAgent = resolvedAgent
    input.releaseScreenIdle(ptyId, resolvedAgent)
    return true
  } catch {
    return false
  }
}
