import type { AgentLaunchSurface } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-surface'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { isAntigravityDiscoveredOnlyEffort } from '../../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import {
  resolveAntigravityLaunchAcceptedEfforts,
  type AntigravityLaunchTarget
} from '../../../../../../agent-session/model-catalog/antigravity-launch-effort'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  createWorkerLaunchReceipt,
  formatDroppedInheritedLaunchWarning,
  resolveWorkerLaunchPreferences
} from './worker-launch-preferences'

export type WorkerStartTarget = { repo?: string; worktree?: string }
export type WorkerStartLaunch = ReturnType<typeof resolveWorkerLaunchPreferences>

function toAntigravityLaunchTarget(
  target: WorkerStartTarget | undefined
): AntigravityLaunchTarget | undefined {
  if (target?.repo) {
    return { kind: 'repo', selector: target.repo }
  }
  return target?.worktree ? { kind: 'worktree-selector', selector: target.worktree } : undefined
}

export async function resolveWorkerStartAgentLaunch(args: {
  runtime: OrcaRuntimeService
  agent: TuiAgent
  openCodeModelLaunchSupported?: boolean
  createsWorktree: boolean
  surface?: AgentLaunchSurface
  model?: string
  effort?: string
  inheritedLaunchPreferences?: boolean
  resolveTarget?: () => Promise<WorkerStartTarget>
}): Promise<WorkerStartLaunch> {
  const needsAntigravityCatalog =
    args.agent === 'antigravity' &&
    Boolean(args.model?.trim()) &&
    isAntigravityDiscoveredOnlyEffort(args.effort?.trim())
  const antigravityEffort = needsAntigravityCatalog
    ? await resolveAntigravityLaunchAcceptedEfforts({
        runtime: args.runtime,
        agent: args.agent,
        model: args.model,
        effort: args.effort,
        target: toAntigravityLaunchTarget(await args.resolveTarget?.())
      })
    : { kind: 'not-needed' as const }
  if (antigravityEffort.kind === 'refused') {
    if (args.inheritedLaunchPreferences && (args.model || args.effort)) {
      return {
        preferences: undefined,
        receipt: createWorkerLaunchReceipt({ agent: args.agent }),
        warning: formatDroppedInheritedLaunchWarning(
          { model: args.model, effort: args.effort },
          antigravityEffort.message
        )
      }
    }
    throw new OrchestrationError('invalid_argument', antigravityEffort.message)
  }
  return resolveWorkerLaunchPreferences({
    agent: args.agent,
    openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
    createsWorktree: args.createsWorktree,
    ...(args.surface ? { surface: args.surface } : {}),
    model: args.model,
    effort: args.effort,
    ...(antigravityEffort.kind === 'accepted'
      ? { acceptedEfforts: antigravityEffort.acceptedEfforts }
      : {}),
    inheritedLaunchPreferences: args.inheritedLaunchPreferences
  })
}
