import type { NativeChatDefaultSettings } from '#shared/agent-launch/choices/structured-native-chat-launch-route'
import type { HostAgentSurfacePreference } from '#shared/agent-launch/choices/agent-launch-settings'

/** New-tab menus follow the target host's surface; other desktop pickers keep this computer's choice. */
export function menuObservationSettings<
  T extends {
    agentDefaultSurface?: NativeChatDefaultSettings['agentDefaultSurface']
    nativeChatProviders?: NativeChatDefaultSettings['nativeChatProviders']
  }
>(
  hostSettings: T | null,
  hostSurface: HostAgentSurfacePreference,
  useHostSurface: boolean
): T | null {
  if (!useHostSurface || !hostSettings) {
    return hostSettings
  }
  if (hostSurface.state === 'value') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: T may carry any other host settings fields; only these two surface fields are overwritten.
    return {
      ...hostSettings,
      agentDefaultSurface: hostSurface.value.agentDefaultSurface,
      nativeChatProviders: hostSurface.value.nativeChatProviders
    } as T
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: T may carry any other host settings fields; only these two surface fields are overwritten.
  return {
    ...hostSettings,
    agentDefaultSurface: undefined,
    nativeChatProviders: undefined
  } as T
}
