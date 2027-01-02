import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useStructuredAgentSessionOwnPermissionState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useHostAgentPermissionSettings } from '@/runtime/agent-launch-settings/use-host-agent-permission-settings'

export function useChatPermissionSettings(settings: GlobalSettings, hostScope: SettingsHostScope) {
  const web = isWebClientLocation()
  // The web preload exposes only its active paired environment in this catalog.
  const webEnvironmentId = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    web ? runtimeEnvironments[0]?.id : undefined
  )
  const environmentId = web ? webEnvironmentId : runtimeTargetEnvironmentId(hostScope.target)
  const capability = useStructuredAgentSessionOwnPermissionState(
    environmentId ? { kind: 'environment', environmentId } : web ? null : { kind: 'local' }
  )
  const permission = useHostAgentPermissionSettings(
    environmentId && capability === 'supported' && (web || hostScope.available)
      ? environmentId
      : null
  )
  return { capability, settings: web || environmentId ? permission : settings }
}
