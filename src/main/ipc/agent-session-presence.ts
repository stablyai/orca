import type { IpcHandleRegistrar } from './lazy-ipc-group'
import {
  onStructuredAgentSessionsHeldChanged,
  structuredAgentSessionsHeld
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { subscribeAgentSessionUploadRemoval } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'

export function registerAgentSessionPresence(
  ipc: IpcHandleRegistrar & { removeHandler?(channel: string): void },
  send: (channel: string, value: boolean | string) => void
) {
  const publish = (held: boolean) => send('app:structuredAgentSessionsHeldChanged', held)
  ipc.handle('app:holdsStructuredAgentSessions', structuredAgentSessionsHeld)
  const stopHeld = onStructuredAgentSessionsHeldChanged(publish)
  const stopUploads = subscribeAgentSessionUploadRemoval((dir) =>
    send('app:agentSessionUploadRemoved', dir)
  )
  return {
    publish: () => publish(structuredAgentSessionsHeld()),
    dispose() {
      stopHeld()
      stopUploads()
      ipc.removeHandler?.('app:holdsStructuredAgentSessions')
    }
  }
}
