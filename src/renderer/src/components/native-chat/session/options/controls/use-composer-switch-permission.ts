import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_SWITCH_PERMISSION_OVERRIDES_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useHostAgentPermissionSettings } from '@/runtime/agent-launch-settings/use-host-agent-permission-settings'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { newChatPermissionMode } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  configuredChatPermissionForSettings,
  type ConfiguredChatPermission
} from '../../../../../../../shared/agent-launch/permissions/agent-chat-switch-permission'

/** Read the owning host only while a switch needs a preview; pinned bots keep their own policy. */
export function useComposerSwitchPermission(
  target: RuntimeClientTarget | undefined,
  agent: string | undefined,
  pinned: string | undefined
): ConfiguredChatPermission | undefined {
  const local = (!target || target.kind === 'local') && !isWebClientLocation()
  const support = useStructuredAgentSessionHostCapabilityState(
    agent && !local ? (target ?? { kind: 'local' }) : null,
    AGENT_SESSION_SWITCH_PERMISSION_OVERRIDES_CAPABILITY,
    true
  )
  const supported = local || support === 'supported'
  const enabled = Boolean(agent) && !pinned && supported
  const environmentId = useAppStoreKeyWhen(
    enabled && !local,
    'runtimeEnvironments',
    (environments) =>
      target?.kind === 'environment' ? target.environmentId : (environments[0]?.id ?? null),
    null
  )
  const remoteSettings = useHostAgentPermissionSettings(environmentId)
  const localSettings = useAppStoreFieldsWhen(
    enabled && local,
    ['settings'],
    useShallow((state) => ({
      agentPermissionDefault: state.settings?.agentPermissionDefault,
      agentPermissionOverrides: state.settings?.agentPermissionOverrides,
      nativeChatPermissionMode: state.settings?.nativeChatPermissionMode
    })),
    null
  )
  if (!agent || !supported) {
    return undefined
  }
  if (pinned) {
    return { mode: newChatPermissionMode(agent, pinned), agentOverride: false }
  }
  const settings = local ? localSettings : remoteSettings
  return settings ? configuredChatPermissionForSettings(agent, settings) : undefined
}
