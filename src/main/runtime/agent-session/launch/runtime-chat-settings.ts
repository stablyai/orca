import { installCustomAcpAgentSettings } from '../../../acp/custom/custom-acp-agent-registry'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { publishNativeChatPreferenceChanges } from './runtime-native-chat-preference-events'

/** Chat settings the host follows: custom ACP agents register as settings define them, and paired
 *  clients hear the chat preferences they show. */
export function installRuntimeChatSettings(
  store: Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'> | null,
  emit: (event: RuntimeClientEvent) => void
): void {
  installCustomAcpAgentSettings(store)
  publishNativeChatPreferenceChanges(store, emit)
}
