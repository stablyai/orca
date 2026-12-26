import {
  BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS,
  BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS
} from '../../shared/backend/backend-native-chat-ipc-channels'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerLazyNativeChatHandlers } from '../ipc/lazy-native-chat-handlers'

/** Registers backend-owned native-chat transcript IPC handlers lazily and tears down watchers on dispose. */
export function registerBackendNativeChatIpcHandlers(options: {
  registrar: AgentHookIpcRegistrar
}): () => Promise<void> | void {
  const { registrar } = options
  for (const channel of BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS) {
    registrar.removeHandler?.(channel)
  }
  for (const channel of BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS) {
    registrar.removeAllListeners?.(channel)
  }
  return registerLazyNativeChatHandlers(registrar)
}
