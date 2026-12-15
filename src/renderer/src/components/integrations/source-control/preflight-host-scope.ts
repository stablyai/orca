import type { PreflightStatusHost } from '@/store/slices/preflight/preflight'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getIntegrationHostScope,
  getProviderAccountScope,
  type ProviderHostScope
} from '../../provider-accounts/provider-account-scope'
import { useScopeServerName } from '../../provider-accounts/use-provider-host-scope'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'

/** Names the host a preflight card's status came from, including when it follows the open workspace. */
export function usePreflightHostScope(
  host: PreflightStatusHost | null,
  fallbackTarget: RuntimeClientTarget,
  followsWorkspaceDescription: string,
  hostScope?: SettingsHostScope
): ProviderHostScope {
  const t = useTranslate()
  const target = hostScope?.target ?? host?.target ?? fallbackTarget
  const serverName = useScopeServerName(target)
  if (hostScope) {
    return getIntegrationHostScope(target, serverName, t)
  }
  const scope = getProviderAccountScope(target, serverName, t)
  if (!host?.followsWorkspace) {
    return scope
  }
  return { label: scope.label, description: followsWorkspaceDescription }
}
