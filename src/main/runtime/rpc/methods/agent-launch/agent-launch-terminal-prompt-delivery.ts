import type { AgentLaunchSurfaceFactory } from '../../../../agent-launch/agent-launch-surface-factories'
import type { HostLaunchContext } from './agent-launch-host-context'
import { deliverTerminalAgentLaunchPrompt } from './agent-launch-terminal-prompt'

/** A launch's approval: the policy's liveness check and a trusted caller's own, both asked again right
 *  before its prompt is written. */
export type TerminalPromptApproval = {
  assertActive?: () => void
  beforeEffect?: () => void
}

/** Delivers a launch's prompt once its terminal exists. While the agent is still starting it goes through
 *  the startup path, which waits for the composer and proves the agent in front; then through the send. */
export function terminalPromptDelivery(
  context: Pick<HostLaunchContext, 'runtime'>,
  approval: TerminalPromptApproval
): NonNullable<AgentLaunchSurfaceFactory['deliverTerminalPrompt']> {
  const { assertActive, beforeEffect } = approval
  const beforeWrite = () => {
    assertActive?.()
    beforeEffect?.()
  }
  const approvalOptions =
    assertActive || beforeEffect ? { assertBeforePromptWrite: beforeWrite } : {}
  return async ({ handle, agent, freshLaunch, terminalCreation, prompt, signal }) => {
    const { runtime } = context
    assertActive?.()
    const launchStarting = freshLaunch || runtime.isTerminalLaunchStarting(handle, agent)
    // A stdin-after-start prompt cannot ride a Windows launch line, so it needs the startup path's Windows proof (#10336).
    if (launchStarting && typeof runtime.deliverStartupFollowup === 'function') {
      return runtime.deliverStartupFollowup(
        handle,
        { agent, prompt: prompt.text },
        {
          agentLaunch: true,
          terminalCreation,
          ...approvalOptions,
          ...(signal ? { signal } : {})
        }
      )
    }
    return deliverTerminalAgentLaunchPrompt({
      runtime,
      handle,
      agent,
      freshLaunch,
      terminalCreation,
      text: prompt.text,
      ...approvalOptions,
      ...(signal ? { signal } : {})
    })
  }
}
