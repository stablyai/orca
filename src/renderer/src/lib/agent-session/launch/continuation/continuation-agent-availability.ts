import { toast } from 'sonner'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useAppStore } from '@/store/index'
import { agentChoicePending } from '../inventory/host-chat-program'
import { worktreeLaunchWorkspace } from '../routing/agent-launch-route-input'
import { isTuiAgentEnabled } from '../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { translate } from '@/i18n/i18n'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchRoute } from '../routing/agent-launch-routing'
import { AgentLaunchChoiceCancelled } from '../inventory/host-chat-program-acquisition'

type DetectContinuationAgents = (
  worktreeId: string,
  signal?: AbortSignal
) => Promise<{ detected: readonly TuiAgent[] | null; offered: readonly TuiAgent[] }>

export async function ensureContinuationAgentAvailable(args: {
  agent: TuiAgent
  worktreeId: string
  route: AgentLaunchRoute
  signal?: AbortSignal
  detectAgents: DetectContinuationAgents
}): Promise<boolean> {
  const state = useAppStore.getState()
  const label = getAgentLabel(args.agent)
  if (!isTuiAgentEnabled(args.agent, state.settings?.disabledTuiAgents)) {
    toast.error(
      translate(
        'components.agentSessionContinuation.agentDisabled',
        '{{agent}} is disabled in Agent settings.',
        { agent: label }
      )
    )
    return false
  }

  let choices: { detected: readonly TuiAgent[] | null; offered: readonly TuiAgent[] }
  try {
    choices = await args.detectAgents(args.worktreeId, args.signal)
  } catch (error) {
    if (error instanceof AgentLaunchChoiceCancelled) {
      return false
    }
    console.error('Agent detection failed for session continuation', error)
    choices = { detected: [], offered: [] }
  }
  if (
    args.route === 'terminal-tui'
      ? choices.detected?.includes(args.agent)
      : choices.offered.includes(args.agent) ||
        agentChoicePending(
          useAppStore.getState(),
          args.agent,
          worktreeLaunchWorkspace(args.worktreeId),
          null
        )
  ) {
    return true
  }

  toast.error(
    translate(
      'components.agentSessionContinuation.agentUnavailable',
      '{{agent}} was not detected on this workspace host.',
      { agent: label }
    )
  )
  return false
}
