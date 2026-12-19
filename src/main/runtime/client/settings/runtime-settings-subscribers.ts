import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { installCustomAcpAgentSettings } from '../../../acp/custom/custom-acp-agent-registry'
import { publishNativeChatPreferenceChanges } from '../../agent-session/launch/runtime-native-chat-preference-events'
import { publishSettingsChanges } from './runtime-settings-change-events'

/** The runtime's settings followers: client change notices and the custom ACP agents settings define. */
export function followRuntimeSettings(
  store: Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'> | null,
  emit: (event: RuntimeClientEvent) => void
): void {
  publishNativeChatPreferenceChanges(store, emit)
  publishSettingsChanges(store, emit)
  installCustomAcpAgentSettings(store)
}
