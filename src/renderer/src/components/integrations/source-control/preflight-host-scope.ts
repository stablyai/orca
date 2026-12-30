import type { PreflightStatusHost } from '@/store/slices/preflight/preflight'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ProviderHostScope } from '../../provider-accounts/provider-account-scope'
import { useProviderAccountScope } from '../../provider-accounts/use-provider-host-scope'

/** Names the host a preflight card's status came from, including when it follows the open workspace. */
export function usePreflightHostScope(
  host: PreflightStatusHost | null,
  fallbackTarget: RuntimeClientTarget,
  followsWorkspaceDescription: string
): ProviderHostScope {
  const scope = useProviderAccountScope(host?.target ?? fallbackTarget)
  if (!host?.followsWorkspace) {
    return scope
  }
  return { label: scope.label, description: followsWorkspaceDescription }
}
