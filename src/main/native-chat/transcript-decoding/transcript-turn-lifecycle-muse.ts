import type { NativeChatTurnLifecycle } from '../../../shared/native-chat/native-chat-types'
import { unwrapMuseLogRecords } from '../../../shared/agent-hook-listener/providers/muse/muse-session-log'
import { extractString } from '../../../shared/text/trimmed-string'
import { museOrderingMs } from '../../ai-vault/scanners/muse/session-scanner-muse-parser'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'

// Frame children hold their records as escaped JSON. Most log lines are large; parse only likely ones.
const RUN_BOUNDARY = /\\?"kind\\?":\\?"(?:started|terminal)\\?"/

/** Muse brackets every run, including ones it starts itself, with `started` and `terminal`. */
export function decodeMuseTurnLifecycle(
  line: string,
  fallbackId: string
): NativeChatTurnLifecycle | null {
  const outer = RUN_BOUNDARY.test(line) ? parseJsonObject(line) : null
  if (!outer) {
    return null
  }
  let lifecycle: NativeChatTurnLifecycle | null = null
  for (const entry of unwrapMuseLogRecords(outer)) {
    const payload = asRecord(entry.payload)
    const event = payload?.kind === 'run' ? asRecord(payload.event) : null
    if (event?.kind === 'started' || event?.kind === 'terminal') {
      lifecycle = {
        state:
          event.kind === 'started'
            ? 'working'
            : event.terminal === 'cancelled'
              ? 'interrupted'
              : 'completed',
        turnId: extractString(payload?.run_id) ?? fallbackId,
        timestamp: museOrderingMs(entry.recorded_at)
      }
    }
  }
  return lifecycle
}
