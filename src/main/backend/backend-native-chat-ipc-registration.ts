import {
  BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS,
  BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS
} from '#shared/backend/backend-native-chat-ipc-channels'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import {
  onStructuredAgentSessionsHeldChanged,
  structuredAgentSessionsHeld
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { subscribeAgentSessionUploadRemoval } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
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
  const disposeTranscripts = registerLazyNativeChatHandlers(registrar)
  registrar.handle('app:holdsStructuredAgentSessions', () => structuredAgentSessionsHeld())
  const publish = (held: boolean): void =>
    broadcastToAllWindows('app:structuredAgentSessionsHeldChanged', held)
  const unsubscribe = onStructuredAgentSessionsHeldChanged(publish)
  // Windows surviving a backend restart may have missed the new host's first change.
  publish(structuredAgentSessionsHeld())
  const stopUploads = subscribeAgentSessionUploadRemoval((uploadDir) =>
    broadcastToAllWindows('app:agentSessionUploadRemoved', uploadDir)
  )
  return () => {
    unsubscribe()
    stopUploads()
    registrar.removeHandler?.('app:holdsStructuredAgentSessions')
    return disposeTranscripts()
  }
}
