import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useStructuredAgentSessionOwnPermissionState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useHostAgentPermissionSettings } from '@/runtime/agent-launch-settings/use-host-agent-permission-settings'

export function useChatPermissionSettings(settings: GlobalSettings) {
  const web = isWebClientLocation()
  // The web preload exposes only its active paired environment in this catalog.
  const environmentId = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    web ? runtimeEnvironments[0]?.id : undefined
  )
  const capability = useStructuredAgentSessionOwnPermissionState(
    web ? (environmentId ? { kind: 'environment', environmentId } : null) : { kind: 'local' }
  )
  const permission = useHostAgentPermissionSettings(
    environmentId && capability === 'supported' ? environmentId : null
  )
  return { capability, settings: web ? permission : settings }
}
