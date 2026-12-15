import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useStructuredAgentSessionOwnPermissionState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useHostAgentPermissionSettings } from '@/runtime/agent-launch-settings/use-host-agent-permission-settings'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'

export function useChatPermissionSettings(settings: GlobalSettings, hostScope?: SettingsHostScope) {
  const web = isWebClientLocation()
  // The web preload exposes only its active paired environment in this catalog.
  const webEnvironmentId = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    web ? runtimeEnvironments[0]?.id : undefined
  )
  const remoteTargetId =
    !web && hostScope?.target.kind === 'environment' ? hostScope.target.environmentId : undefined
  const onRemote = remoteTargetId !== undefined
  const available = !onRemote || Boolean(hostScope?.available)
  const environmentId = web ? webEnvironmentId : available ? remoteTargetId : undefined
  const capabilityTarget =
    web || onRemote
      ? environmentId
        ? { kind: 'environment' as const, environmentId }
        : null
      : { kind: 'local' as const }
  const capability = useStructuredAgentSessionOwnPermissionState(capabilityTarget)
  const permission = useHostAgentPermissionSettings(
    environmentId && capability === 'supported' ? environmentId : null
  )
  return {
    capability,
    available,
    scopedToServer: web || onRemote,
    settings: web || onRemote ? permission : settings
  }
}
