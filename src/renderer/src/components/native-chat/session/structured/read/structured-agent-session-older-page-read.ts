import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { NativeChatOlderPageResult } from '../../../viewport/history/native-chat-pagination'

/** Bounded so a busy stream cannot turn one scroll-to-top into an endless read chain. */
export const OLDER_PAGE_ANCHOR_ATTEMPTS = 3

export async function readStructuredAgentSessionOlderPage(args: {
  target: RuntimeClientTarget
  sessionId: string
  fromSequence?: number
  getState: () => StructuredAgentSessionState
  apply: (action: StructuredAgentSessionAction) => void
  shouldStop: () => boolean
}): Promise<NativeChatOlderPageResult> {
  const { target, sessionId, fromSequence, getState, apply, shouldStop } = args
  try {
    // Head trimming can invalidate the page anchor; retry from a fresh anchor rather than leave a gap.
    for (let attempt = 0; attempt < OLDER_PAGE_ANCHOR_ATTEMPTS; attempt += 1) {
      const cursor = oldestStructuredAgentSessionCursor(getState())
      if (shouldStop()) {
        return 'superseded'
      }
      if (!cursor) {
        return 'exhausted'
      }
      if (fromSequence !== undefined && cursor.sequence <= fromSequence) {
        return 'unchanged'
      }
      const result = await callStructuredAgentSession<AgentSessionHistoryResult>(
        target,
        'agentSession.history',
        {
          sessionId,
          direction: 'before',
          cursor,
          limit: AGENT_SESSION_HISTORY_MAX_LIMIT,
          ...(fromSequence !== undefined ? { fromSequence } : {})
        }
      )
      if (shouldStop()) {
        return 'superseded'
      }
      if (!result.ok) {
        return 'failed'
      }
      // The reducer drops a page whose anchor slid, so only an intact anchor lands.
      if (oldestStructuredAgentSessionCursor(getState())?.sequence === cursor.sequence) {
        apply({ type: 'older-page', requestedCursor: cursor, page: result.page })
        if (oldestStructuredAgentSessionCursor(getState())?.sequence !== cursor.sequence) {
          return 'applied'
        }
        return getState().hasOlder ? 'unchanged' : 'exhausted'
      }
    }
    return 'unchanged'
  } catch {
    // Failed pages leave history intact; retry controls or read-generation invalidation re-enable paging.
    return shouldStop() ? 'superseded' : 'failed'
  }
}
