import { useShallow } from '@/store/shallow'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useHostAgentPermissionSettings } from '@/runtime/agent-launch-settings/use-host-agent-permission-settings'
import type { NewChatPermissionSettings } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Owning host's Agent Permissions while previewing an in-chat agent switch. */
export function useComposerSwitchPermissionSettings(
  target: RuntimeClientTarget | undefined,
  enabled: boolean
): NewChatPermissionSettings | null {
  const ownComputer = (!target || target.kind === 'local') && !isWebClientLocation()
  const environmentId = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    !enabled || ownComputer
      ? null
      : target?.kind === 'environment'
        ? target.environmentId
        : (runtimeEnvironments[0]?.id ?? null)
  )
  const hostSettings = useHostAgentPermissionSettings(environmentId)
  const localSettings = useAppStoreFields(
    ['settings'],
    useShallow((state) =>
      enabled && ownComputer
        ? {
            agentPermissionDefault: state.settings?.agentPermissionDefault,
            agentPermissionOverrides: state.settings?.agentPermissionOverrides,
            nativeChatPermissionMode: state.settings?.nativeChatPermissionMode
          }
        : null
    )
  )
  if (!enabled) {
    return null
  }
  return ownComputer ? localSettings : hostSettings
}
