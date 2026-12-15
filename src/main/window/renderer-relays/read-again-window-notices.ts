import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'

/** The notices that tell every window to read again; each carries nothing a window couldn't read for itself. */
export function readAgainWindowNotices(routing: {
  sendToAllFull: (channel: string, payload?: unknown) => unknown
}): Pick<RuntimeNotifier, 'peerMailReturned' | 'ownerInboxChanged' | 'mcpServersChanged'> {
  return {
    peerMailReturned: () => routing.sendToAllFull('runtime:peerMailReturned'),
    ownerInboxChanged: (change) => routing.sendToAllFull('runtime:ownerInboxChanged', change),
    mcpServersChanged: () => routing.sendToAllFull('runtime:mcpServersChanged')
  }
}
