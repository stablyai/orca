import { isWebClientLocation } from '../../../app-shell/platform/web-client-location'
import { useAppStore } from '../../../store/index'
import { isRuntimeHostContactRevoked } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  isAntigravityStatusBarItemAvailable,
  isStatusBarItemAvailable,
  isZcodeStatusBarItemAvailable
} from './status-bar-agent-gating'

/** Keep CLI toggles visible until detection proves their agent missing; remote hosts have their own PATH. */
export function useAvailableStatusBarToggles<T extends { id: StatusBarItem }>(
  toggles: readonly T[]
): T[] {
  const detectedAgentIds = useAppStore((s) => s.detectedAgentIds)
  const antigravity = useAppStore((s) => s.rateLimits.antigravity)
  const antigravityTarget = useAppStore((s) => s.rateLimits.antigravityTarget)
  const hasAntigravityAccounts = useAppStore(
    (s) => (s.rateLimits.antigravityAccounts?.length ?? 0) > 0
  )
  const zcodePlanApiKeyConfigured = useAppStore((s) => s.rateLimits.zcodePlanApiKeyConfigured)
  const webClient = isWebClientLocation()
  const hasRemoteEnvironments = useAppStore(
    (s) =>
      !webClient &&
      (s.runtimeEnvironments ?? []).some(
        (env) => !isRuntimeHostContactRevoked(s.runtimeStatusByEnvironmentId?.get(env.id))
      )
  )
  const effectiveDetectedAgentIds = hasRemoteEnvironments ? null : detectedAgentIds
  return toggles.filter((t) => {
    if (t.id === 'antigravity') {
      return isAntigravityStatusBarItemAvailable(
        effectiveDetectedAgentIds,
        antigravity,
        antigravityTarget,
        hasAntigravityAccounts
      )
    }
    if (t.id === 'zcode') {
      return isZcodeStatusBarItemAvailable(effectiveDetectedAgentIds, zcodePlanApiKeyConfigured)
    }
    return isStatusBarItemAvailable(t.id, effectiveDetectedAgentIds)
  })
}
