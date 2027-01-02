import { writeUnverifiable } from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import type { PaneRestarts } from '../../../session-lifecycle/pane-restarts-contract'

/** A chat send's check again at each write: the agent can leave while the send waits for focus or between chunks. */
export function chatAgentPresenceGuard(
  restarts: Pick<PaneRestarts, 'chatSendRefusal'>,
  params: { terminal: string; chatInput?: true }
): (() => Promise<void>) | undefined {
  if (params.chatInput !== true) {
    return undefined
  }
  return async () => {
    if (await restarts.chatSendRefusal(params.terminal, true)) {
      throw new Error('terminal_guard_agent_exited')
    }
  }
}

/** A send that failed after some of its bytes went out: what arrived is unknown, so it is never reported as refused. */
export function partialSend(handle: string) {
  return {
    send: {
      handle,
      accepted: false,
      bytesWritten: 0,
      writeSettlement: writeUnverifiable('partial_write', true)
    }
  }
}

/** Counts the request's writes, so a refusal after bytes went out reports them as delivered. */
export function trackWrites(inner: ((ptyId: string) => Promise<void>) | undefined) {
  const writes = {
    any: false,
    afterWrite: async (ptyId: string): Promise<void> => {
      writes.any = true
      await inner?.(ptyId)
    }
  }
  return writes
}
