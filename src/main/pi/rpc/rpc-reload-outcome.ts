import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { PiRpcSession } from './rpc-session'
import { PI_RELOAD_STATUS_KEY } from './background-work/rpc-background-work-bridge-source'

const FAILED_PREFIX = 'failed:'
const MAX_STATUS_CHARS = 1024

/** What the bridge's /reload did, as a chat row; null for every other frame. */
export function piRpcReloadOutcome(
  frame: JsonlRpcRecord
): { reloaded: boolean; row: ProviderTimelineEvent } | null {
  const { method, statusKey, statusText, id } = frame
  if (method !== 'setStatus' || statusKey !== PI_RELOAD_STATUS_KEY) {
    return null
  }
  if (typeof statusText !== 'string') {
    return null
  }
  const reloaded = statusText === 'done'
  const text = reloaded
    ? 'Pi reloaded its extensions, skills, prompts, and context files.'
    : statusText.startsWith(FAILED_PREFIX)
      ? `Pi could not reload: ${statusText.slice(FAILED_PREFIX.length, MAX_STATUS_CHARS)}`
      : 'Wait for Pi to finish before reloading.'
  return {
    reloaded,
    row: {
      type: 'item.close',
      item: `reload:${String(id)}`,
      body: { kind: 'status', tone: reloaded ? 'info' : 'warning', text }
    }
  }
}

/** Shows the outcome and rereads the commands a reload may have changed; false for every other frame. */
export function receivePiReloadOutcome(
  frame: JsonlRpcRecord,
  session: Pick<PiRpcSession, 'turns' | 'startup' | 'openedLink'>
): boolean {
  const outcome = piRpcReloadOutcome(frame)
  if (!outcome) {
    return false
  }
  session.turns.showRows([outcome.row])
  // An open reads the commands itself.
  if (outcome.reloaded && session.openedLink) {
    void session.startup.readCommands()
  }
  return true
}
