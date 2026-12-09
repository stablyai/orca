import { WORKER_METHODS } from '../../../../shared/plugins/workers/plugin-host-protocol'
import {
  pluginRequest,
  type PluginEnvelope
} from '../../../../shared/plugins/frames/plugin-protocol'
import type { PluginTerminalStreamChannel } from '../host-api/plugin-host-call-scope'

/** One worker's terminal stream traffic: messages acked by `res`, and the streams it keeps open. */
export function createPluginWorkerTerminalStreams(input: {
  nextId: () => number
  send: (message: PluginEnvelope) => void
}) {
  const unacked = new Map<number, () => void>()
  const openStreams = new Set<() => void>()
  let closed = false
  const channel: PluginTerminalStreamChannel = {
    send(message, onTaken) {
      if (closed) {
        return
      }
      const id = input.nextId()
      unacked.set(id, onTaken)
      input.send(pluginRequest(id, WORKER_METHODS.streamTerminal, message))
    },
    open(onClose) {
      if (closed) {
        return null
      }
      // Why wrap: each stream is its own entry even if two pass the same callback.
      const entry = (): void => onClose()
      openStreams.add(entry)
      return { close: () => void openStreams.delete(entry) }
    }
  }
  return {
    channel,
    /** Settles a stream message's ack; false for any other id. */
    settle(id: number): boolean {
      const onTaken = unacked.get(id)
      if (!onTaken) {
        return false
      }
      unacked.delete(id)
      onTaken()
      return true
    },
    openCount: () => openStreams.size,
    /** The worker is going or gone: every stream ends, and nothing more is sent. */
    closeAll(): void {
      if (closed) {
        return
      }
      closed = true
      unacked.clear()
      const streams = [...openStreams]
      openStreams.clear()
      for (const onClose of streams) {
        onClose()
      }
    }
  }
}
