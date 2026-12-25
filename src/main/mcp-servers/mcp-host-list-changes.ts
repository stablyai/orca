import { createListenerSet } from '../../shared/collections/listener-set'

// Tells this host's own followers (the agent-file sync) that its MCP server list changed, beside the
// clients the runtime tells. Nothing listens until a host starts the sync, so tests write no files.
const listeners = createListenerSet()

export const onMcpHostListChanged = listeners.subscribe

export function noteMcpHostListChanged(): void {
  listeners.notify()
}
