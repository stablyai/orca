import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import {
  isAgentForegroundProcess,
  requiresVerifiedForegroundAgent
} from '../../../../shared/agent-status/process/agent-process-recognition'

export function verifiedForegroundAgentForProcess(
  processName: string,
  verified: TerminalAgent | null | undefined
): TerminalAgent | null {
  if (!verified || !isTuiAgent(verified) || !requiresVerifiedForegroundAgent(verified)) {
    return null
  }
  return isAgentForegroundProcess(processName, verified, { verifiedForegroundAgent: verified })
    ? verified
    : null
}
