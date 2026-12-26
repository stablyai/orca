import { AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE } from '../../shared/agent-launch/contracts/agent-launch-surface'
import type {
  AgentLaunchIntent,
  AgentLaunchModeReceipt
} from '#shared/agent-launch/contracts/agent-launch-intent'
import type { AgentLaunchExecution } from './agent-launch-execution'
import { formatAgentTypeLabel } from '../../shared/agent-status/presentation/agent-type-label'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { DOWNGRADE_DETAIL } from './agent-launch-mode-wording'

export type AgentLaunchSurfaceUnavailablePhase =
  | 'before-effects'
  | 'created-workspace'
  | 'surface-create'

export type AgentLaunchSurfaceUnavailableData = {
  reason?: string
  phase?: AgentLaunchSurfaceUnavailablePhase
  noFallback?: true
  worktreeId?: string
  wslDistro?: string
  nextSteps?: string[]
}

/** A chat refusal can follow workspace creation. Only pre-effect refusals are safe to replay as such. */
export class AgentLaunchSurfaceUnavailableError extends OrchestrationError {
  override readonly data?: AgentLaunchSurfaceUnavailableData

  /** `data` adds machine-readable `reason`/`phase` and any recovery (`nextSteps`); the code and message stay what older clients match. */
  constructor(
    message: string,
    /** Why the chat can't open, so a caller can branch on a machine-readable reason. */
    readonly reason?: string,
    data?: Omit<AgentLaunchSurfaceUnavailableData, 'reason'>
  ) {
    const merged: AgentLaunchSurfaceUnavailableData = {
      ...(reason ? { reason } : {}),
      ...data
    }
    const wireData = Object.keys(merged).length > 0 ? merged : undefined
    super(AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE, message, wireData)
    this.data = wireData
  }
}

export function createAgentLaunchSurfaceUnavailableError(args: {
  agent?: string
  reason: string
  phase: AgentLaunchSurfaceUnavailablePhase
  noFallback?: boolean
  worktreeId?: string
  detail: string
}): AgentLaunchSurfaceUnavailableError {
  const label = args.agent ? formatAgentTypeLabel(args.agent) : 'Agent'
  const message = args.noFallback
    ? `${label} can't open as a chat here because ${args.detail}. No fallback terminal was started.`
    : `${label} can't open as a chat here because ${args.detail}. Start it in a terminal instead.`
  return new AgentLaunchSurfaceUnavailableError(message, args.reason, {
    phase: args.phase,
    ...(args.noFallback ? { noFallback: true as const } : {}),
    ...(args.worktreeId ? { worktreeId: args.worktreeId } : {})
  })
}

export function strictChatRequested(
  { intent, promptPolicy }: AgentLaunchExecution,
  preflight: AgentLaunchModeReceipt
): boolean {
  if (!intent.noFallback) {
    return false
  }
  if (intent.surface !== 'chat') {
    throw new Error('agent_launch_no_fallback_requires_chat_surface')
  }
  if (preflight.mode !== 'structured' || promptPolicy === 'legacy-host' || intent.reuseTerminal) {
    throw strictChatSurfaceRefusal(intent, 'before-effects')
  }
  return true
}

export function strictChatSurfaceRefusal(
  intent: Pick<AgentLaunchIntent, 'agent' | 'target'>,
  phase: AgentLaunchSurfaceUnavailablePhase,
  worktreeId?: string
): AgentLaunchSurfaceUnavailableError {
  return createAgentLaunchSurfaceUnavailableError({
    agent: intent.agent,
    reason: 'structured_unsupported_on_host',
    phase,
    noFallback: true,
    ...(intent.target.kind !== 'existing' ? { worktreeId } : {}),
    detail: DOWNGRADE_DETAIL.structured_unsupported_on_host
  })
}
