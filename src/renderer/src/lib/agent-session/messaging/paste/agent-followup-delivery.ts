import { pasteDraftToAgentPtyWhenReady } from '@/lib/agent-session/messaging/paste/agent-paste-draft'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { requiresVerifiedForegroundAgent } from '../../../../../../shared/agent-status/process/agent-process-recognition'
import {
  agentHoldsPty,
  createAgentPtyOwnership,
  type AgentPtyOwnership
} from './agent-pty-ownership'

export async function sendFollowupPromptWhenAgentReady(args: {
  ptyId: string
  agent: TuiAgent
  prompt: string
}): Promise<boolean> {
  const { ptyId, agent, prompt } = args
  const requiresVerification = requiresVerifiedForegroundAgent(agent)
  const ownership = requiresVerification ? createAgentPtyOwnership(ptyId, agent) : undefined
  if (!(await waitForAgentForeground(ptyId, agent, ownership))) {
    return false
  }
  // Why: an agent in front may not read input yet; Kimi drops text typed before its composer is up (#10336).
  try {
    return await pasteDraftToAgentPtyWhenReady({
      ptyId,
      content: prompt,
      agent,
      submit: true,
      forcePaste: true,
      ...(ownership ? { ownership } : {}),
      // An agent that exited during the readiness wait must not have its prompt pasted into the shell.
      // Verified agents get the same fresh proof inside the locked paste transaction instead.
      ...(requiresVerification ? {} : { beforePaste: () => agentHoldsPty(ptyId, agent, true) })
    })
  } catch {
    return false
  }
}

// Require positive readiness before sending delayed user/task text, or it could land in an arbitrary shell.
async function waitForAgentForeground(
  ptyId: string,
  agent: TuiAgent,
  ownership?: AgentPtyOwnership
): Promise<boolean> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, 150))
    }
    if (await agentHoldsPty(ptyId, agent, attempt >= 4, ownership)) {
      return true
    }
  }
  return false
}
