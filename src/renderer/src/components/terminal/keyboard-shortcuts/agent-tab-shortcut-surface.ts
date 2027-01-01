import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { nativeChatPreferenceFor } from '#shared/agent-launch/choices/structured-native-chat-launch-route'
import type { AgentLaunchPreferences } from '../../../runtime/agent-launch-settings/host-agent-launch-preferences-resource'

export function resolveShortcutSurfaceLaunch(
  preferences: AgentLaunchPreferences,
  agent: TuiAgent,
  remoteOwner: boolean
): { preferredSurface?: 'chat'; requestedSurface?: 'terminal' } {
  return !remoteOwner
    ? {}
    : nativeChatPreferenceFor(preferences.nativeChatDefaults, agent)
      ? { preferredSurface: 'chat' }
      : { requestedSurface: 'terminal' }
}
