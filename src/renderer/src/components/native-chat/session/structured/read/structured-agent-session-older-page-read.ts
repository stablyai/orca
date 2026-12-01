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
import type {
  NativeChatFindHistoryRequest,
  NativeChatOlderPageResult
} from '../../../viewport/history/native-chat-pagination'
import { catchUpReturnToLivePage } from './structured-agent-session-return-to-live'

/** Bounded so a busy stream cannot turn one scroll-to-top into an endless read chain. */
export const OLDER_PAGE_ANCHOR_ATTEMPTS = 3
/** Newer rows included after a jumped Find target so surrounding context stays visible. */
const FIND_WINDOW_TRAILING_SEQUENCES = 40

export async function readStructuredAgentSessionOlderPage(args: {
  target: RuntimeClientTarget
  sessionId: string
  getState: () => StructuredAgentSessionState
  apply: (action: StructuredAgentSessionAction) => void
  shouldStop: () => boolean
  find?: NativeChatFindHistoryRequest
}): Promise<NativeChatOlderPageResult> {
  const { target, sessionId, getState, apply, shouldStop, find } = args
  if (find && (!find.returnToLive || getState().hasNewer)) {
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
  const initialState = getState()
  if (initialState.items.some((item) => item.itemId === find.entryId)) {
    return 'applied'
  }
  const epoch = initialState.epoch
  if (!epoch || (!find.returnToLive && find.sequence === undefined)) {
    return 'exhausted'
  }
  const liveSequence = initialState.cursor?.sequence
  const nearLiveTail =
    find.returnToLive === true ||
    (liveSequence !== undefined &&
      find.sequence !== undefined &&
      find.sequence + FIND_WINDOW_TRAILING_SEQUENCES >= liveSequence)
  const readWindow = async (
    params:
      | { direction: 'tail' }
      | { direction: 'before'; cursor: { epoch: string; sequence: number } }
  ) =>
    callStructuredAgentSession<AgentSessionHistoryResult>(target, 'agentSession.history', {
      sessionId,
      ...params,
      limit: AGENT_SESSION_HISTORY_MAX_LIMIT
    })
  const superseded = () => find.signal.aborted || shouldStop() || getState().epoch !== epoch
  try {
    let response = await readWindow(
      nearLiveTail
        ? { direction: 'tail' }
        : {
            direction: 'before',
            cursor: { epoch, sequence: find.sequence! + FIND_WINDOW_TRAILING_SEQUENCES }
          }
    )
    if (superseded()) {
      return 'superseded'
    }
    if (!response.ok) {
      return 'failed'
    }
    const applyCaughtUpReturnToLive = async (
      initialPage: typeof response.page
    ): Promise<NativeChatOlderPageResult> => {
      const caughtUp = await catchUpReturnToLivePage({
        target,
        sessionId,
        initialPage,
        getState,
        shouldStop: superseded
      })
      if (caughtUp.status === 'superseded') {
        return 'superseded'
      }
      if (caughtUp.status === 'reset') {
        apply({
          type: 'event',
          event: {
            type: 'reset',
            sessionId,
            reset: caughtUp.result.reset,
            page: caughtUp.result.page,
            fence: caughtUp.result.fence ?? 0
          }
        })
        return 'applied'
      }
      if (caughtUp.status === 'stale') {
        return 'unchanged'
      }
      apply({ type: 'return-to-live', page: caughtUp.page })
      return 'applied'
    }
    if (find.returnToLive) {
      return await applyCaughtUpReturnToLive(response.page)
    }
    if (!response.page.items.some((item) => item.itemId === find.entryId)) {
      // A dense batch or byte budget cut above the target; retry anchored right after its sequence.
      response = await readWindow({
        direction: 'before',
        cursor: { epoch, sequence: find.sequence! + 1 }
      })
      if (superseded()) {
        return 'superseded'
      }
      if (!response.ok) {
        return 'failed'
      }
    }
    if (!response.page.items.some((item) => item.itemId === find.entryId)) {
      return 'exhausted'
    }
    if (response.page.hasNewer) {
      apply({ type: 'history-window', page: response.page })
      return 'applied'
    }
    return await applyCaughtUpReturnToLive(response.page)
  } catch {
    return superseded() ? 'superseded' : 'failed'
  }
}
