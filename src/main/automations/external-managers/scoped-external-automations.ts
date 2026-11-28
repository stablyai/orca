import type {
  ScopedExternalAutomationRequest,
  ScopedExternalManagerActionRequest,
  ScopedExternalManagerListRequest
} from '../../../shared/automations/external/external-automation-scope'
import {
  resolveExternalAutomationScope,
  type DesktopSshTargetRegistry,
  type ResolvedExternalAutomationScope
} from './external-automation-owner-guard'
import {
  externalAutomationManagerCacheKey,
  type ExternalAutomationManagerCache,
  type ExternalAutomationManagerCacheEntry
} from './external-automation-manager-cache'
import type { ExternalAutomationProbeScheduler } from './external-automation-probe-scheduler'
import { listLocalManager } from './external-manager-discovery'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import { runExternalAutomationAction } from './external-manager-mutations'

export type ScopedExternalAutomationDeps = {
  registry: DesktopSshTargetRegistry
  scheduler: ExternalAutomationProbeScheduler
  cache: ExternalAutomationManagerCache
}

export type ScopedExternalAutomations = {
  listManager: (
    request: ScopedExternalManagerListRequest
  ) => Promise<ExternalAutomationManagerCacheEntry>
  runAction: (request: ScopedExternalManagerActionRequest) => Promise<void>
}

/** Revalidate captured owners on each call so stale dialogs cannot act on replacement hosts. */
export function createScopedExternalAutomations(
  deps: ScopedExternalAutomationDeps
): ScopedExternalAutomations {
  const resolve = (request: ScopedExternalAutomationRequest): ResolvedExternalAutomationScope =>
    resolveExternalAutomationScope(request, deps.registry)
  let refreshSequence = 0
  return {
    async listManager(request) {
      const scope = resolve(request)
      const key = { ownerKey: scope.ownerKey, provider: scope.provider }
      // An explicit refresh (Retry) must not join a probe that was already running when it was asked for.
      const refreshSuffix = request.refresh ? `#refresh-${++refreshSequence}` : ''
      return await deps.cache.resolve(
        key,
        (ownerGeneration) =>
          deps.scheduler.schedule({
            // A probe begun before an action must not answer reads that start after it.
            key: `${externalAutomationManagerCacheKey(key)}#${ownerGeneration}${refreshSuffix}`,
            scopeKey: scope.ownerKey,
            run: () =>
              scope.sshTarget
                ? Promise.reject(new SshHostNotServedError(scope.sshTarget.id))
                : listLocalManager(scope.provider)
          }),
        { refresh: request.refresh }
      )
    },
    async runAction(request) {
      const scope = resolve(request)
      await runExternalAutomationAction({
        managerId: scope.managerId,
        provider: scope.provider,
        target: scope.target,
        jobId: request.jobId,
        action: request.action
      })
      deps.cache.invalidateOwner(scope.ownerKey)
    }
  }
}
