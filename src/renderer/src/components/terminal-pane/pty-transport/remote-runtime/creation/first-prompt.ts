import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import {
  hostedAgentPromptDelivery,
  type LaunchAgentStartupPromptPlan
} from '@/lib/agent-session/launch/prompt/launch-agent-startup-prompt-plan'
import { beginAgentStartupDeliveryAttempt } from '@/lib/agent-session/launch/startup/agent-startup-delayed-delivery'
import type { FreshWorkspaceAgentLaunch } from '@/lib/workspace/creation/worktree-startup-payload'
import { deliverCreatedWebRuntimeAgentSessionPrompt } from '@/runtime/hosted-terminals/creation/web-runtime-created-agent-prompt-delivery'
import { webTerminalPlacementParentTabId } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'
import type { CreatedSession } from './created-session'

/** The prompt a new agent starts with; the plan says whether its launch already carries it. */
export type FirstPrompt = {
  agent: TuiAgent
  launch: FreshWorkspaceAgentLaunch
  plan: LaunchAgentStartupPromptPlan
  launchToken: string | undefined
}

/** What a create gave back, with the prompt of the launch that ran: after a lost answer that is the first one. */
export type StartedSession = CreatedSession & { firstPrompt: FirstPrompt | null }

/** Types the prompt in when the launch could not carry it, then ends the launch notice. */
export function deliverFirstPrompt(
  { agent, launch, plan, launchToken }: FirstPrompt,
  created: CreatedSession,
  pane: {
    environmentId: string
    worktreeId: string
    tabId: string | undefined
    stillShows: () => boolean
  }
): void {
  const { terminal } = created
  const { environmentId, worktreeId } = pane
  const tabId =
    created.disposition !== undefined && terminal.tabId
      ? toWebTerminalSurfaceTabId(webTerminalPlacementParentTabId(terminal.tabId))
      : pane.tabId
  if (
    launchToken &&
    tabId &&
    !beginAgentStartupDeliveryAttempt({ worktreeId, tabId, launchToken })
  ) {
    return
  }
  void deliverCreatedWebRuntimeAgentSessionPrompt(
    { outcome: { status: 'created' }, hostTabId: terminal.tabId },
    {
      agent,
      rendererTabId: tabId,
      ...hostedAgentPromptDelivery(plan, launch.prompt, launch.promptDelivery),
      launchPty: Promise.resolve(toRemoteRuntimePtyId(terminal.handle, environmentId)),
      beforePaste: pane.stillShows
    }
  )
    .catch(() => false)
    .then(async (promptDelivered) => {
      const { completeWebHostAgentLaunch } =
        await import('@/lib/agent-session/launch/new-tab/web-host-agent-launch-completion')
      completeWebHostAgentLaunch({
        agent,
        worktreeId,
        activate: false,
        prompt: launch.prompt,
        submitFollowup: true,
        hostTabId: terminal.tabId,
        outcome: { status: 'created' },
        promptDelivered,
        legacyPreparationCancelled: false,
        failureMessage: ''
      })
    })
}
