import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryPage,
  type AgentSessionHistoryResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type {
  NativeChatFindHistoryRequest,
  NativeChatOlderPageResult
} from '../../../viewport/history/native-chat-pagination'
import { collectNativeChatFindHistory } from '../../../viewport/history/collect-native-chat-find-history'

/** Bounded so a busy stream cannot turn one scroll-to-top into an endless read chain. */
export const OLDER_PAGE_ANCHOR_ATTEMPTS = 3

export async function readStructuredAgentSessionOlderPage(args: {
  target: RuntimeClientTarget
  sessionId: string
  getState: () => StructuredAgentSessionState
  apply: (action: StructuredAgentSessionAction) => void
  shouldStop: () => boolean
  find?: NativeChatFindHistoryRequest
}): Promise<NativeChatOlderPageResult> {
  const { target, sessionId, getState, apply, shouldStop, find } = args
  if (find) {
    return readStructuredFindHistory({ target, sessionId, getState, apply, shouldStop, find })
  }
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
      const result = await callStructuredAgentSession<AgentSessionHistoryResult>(
        target,
        'agentSession.history',
        { sessionId, direction: 'before', cursor, limit: AGENT_SESSION_HISTORY_MAX_LIMIT }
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

async function readStructuredFindHistory({
  target,
  sessionId,
  getState,
  apply,
  shouldStop,
  find
}: {
  target: RuntimeClientTarget
  sessionId: string
  getState: () => StructuredAgentSessionState
  apply: (action: StructuredAgentSessionAction) => void
  shouldStop: () => boolean
  find: NativeChatFindHistoryRequest
}): Promise<NativeChatOlderPageResult> {
  const initial = oldestStructuredAgentSessionCursor(getState())
  if (!initial) {
    return 'exhausted'
  }
  const superseded = () => {
    const current = oldestStructuredAgentSessionCursor(getState())
    return shouldStop() || current?.epoch !== initial.epoch || current.sequence !== initial.sequence
  }
  const { pages, result } = await collectNativeChatFindHistory({
    find,
    initial,
    superseded,
    read: async (cursor) => {
      const response = await callStructuredAgentSession<AgentSessionHistoryResult>(
        target,
        'agentSession.history',
        {
          sessionId,
          direction: 'before',
          cursor,
          limit: AGENT_SESSION_HISTORY_MAX_LIMIT
        }
      )
      return response.ok && response.page.epoch === cursor.epoch ? response.page : null
    },
    advance: (page, cursor) =>
      page.hasOlder && page.window.nextCursor.sequence < cursor.sequence
        ? page.window.nextCursor
        : null,
    contains: (page, entryId) => page.items.some((item) => item.itemId === entryId)
  })
  if (find.signal.aborted || superseded()) {
    return 'superseded'
  }
  if (pages.length) {
    apply({
      type: 'older-page',
      requestedCursor: initial,
      contiguous: true,
      page: combineStructuredFindPages(pages)
    })
  }
  return result
}

function combineStructuredFindPages(pages: AgentSessionHistoryPage[]): AgentSessionHistoryPage {
  const latest = pages[0]!
  pages.reverse()
  const oldest = pages[0]!
  return {
    ...latest,
    items: pages.flatMap((page) => page.items),
    submissions: pages.flatMap((page) => page.submissions),
    removedItemIds: pages.flatMap((page) => page.removedItemIds),
    subagentRoster: pages.flatMap((page) => page.subagentRoster ?? []),
    hasOlder: oldest.hasOlder,
    window: {
      ...oldest.window,
      newest: latest.window.newest
    }
  }
}
