import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PreflightStatus } from '../../../../preload/api/preflight/preflight-api'
import type { TaskProvider } from '../../../../shared/work-items/task-providers'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { RuntimeProviderPreflightStatus } from './source-selection/task-source-provider-availability'

export type ProviderPreflightRefreshTargets = {
  desktop: boolean
  runtimeHostIds: readonly TaskSourceContext['hostId'][]
}

function toolIsUnavailable(taskSource: TaskProvider, status: PreflightStatus | null): boolean {
  if (!status) {
    return false
  }
  const tool =
    taskSource === 'github' ? status.gh : taskSource === 'gitlab' ? status.glab : undefined
  return tool !== undefined && (!tool.installed || !tool.authenticated)
}

export function selectProviderPreflightRefreshTargets(args: {
  taskSource: TaskProvider
  contexts: readonly TaskSourceContext[]
  preflightStatus: PreflightStatus | null
  preflightStatusChecked: boolean
  preflightStatusCurrent: boolean
  preflightDescribesDesktop: boolean
  /** A failed desktop request leaves the last status stale and must be retried on the next open. */
  desktopPreflightFailed: boolean
  runtimePreflightStatusByHostId: ReadonlyMap<
    TaskSourceContext['hostId'],
    RuntimeProviderPreflightStatus
  >
}): ProviderPreflightRefreshTargets {
  if (args.taskSource !== 'github' && args.taskSource !== 'gitlab') {
    return { desktop: false, runtimeHostIds: [] }
  }

  let desktop = false
  const runtimeHostIds = new Set<TaskSourceContext['hostId']>()

  for (const context of args.contexts) {
    const parsed = parseExecutionHostId(context.hostId)
    if (parsed?.kind !== 'runtime') {
      if (
        args.preflightStatusCurrent &&
        args.preflightStatusChecked &&
        args.preflightDescribesDesktop &&
        (args.desktopPreflightFailed || toolIsUnavailable(args.taskSource, args.preflightStatus))
      ) {
        desktop = true
      }
      continue
    }

    const hostStatus = args.runtimePreflightStatusByHostId.get(context.hostId)
    if (hostStatus?.checked && toolIsUnavailable(args.taskSource, hostStatus.status)) {
      runtimeHostIds.add(context.hostId)
    }
  }

  return { desktop, runtimeHostIds: [...runtimeHostIds] }
}

/** A target forced this recently is not forced again: the cooldown keeps reopening Tasks cheap. */
export const PROVIDER_PREFLIGHT_FORCE_COOLDOWN_MS = 10 * 60_000

/**
 * Force each stale target at most once per cooldown. A target that stays unavailable must not
 * re-force on every Tasks open or when a sibling finishes, but a later open must still be able to
 * see a sign-in that happened after an earlier forced check.
 */
export function claimProviderPreflightForcedRefreshes(args: {
  targets: ProviderPreflightRefreshTargets
  attempts: Map<string, number>
  attemptScope: string
  desktopIsWsl?: boolean
  now?: number
  cooldownMs?: number
}): ProviderPreflightRefreshTargets {
  const now = args.now ?? Date.now()
  const cooldownMs = args.cooldownMs ?? PROVIDER_PREFLIGHT_FORCE_COOLDOWN_MS
  if (args.attempts.size > 256) {
    for (const [key, attemptedAt] of args.attempts) {
      if (now - attemptedAt >= cooldownMs) {
        args.attempts.delete(key)
      }
    }
  }
  const claim = (target: string): boolean => {
    const key = `${args.attemptScope}|${target}`
    const attemptedAt = args.attempts.get(key)
    if (attemptedAt !== undefined && now - attemptedAt < cooldownMs) {
      return false
    }
    args.attempts.set(key, now)
    return true
  }
  return {
    desktop: !args.desktopIsWsl && args.targets.desktop && claim('desktop'),
    runtimeHostIds: args.targets.runtimeHostIds.filter((hostId) => claim(hostId))
  }
}
