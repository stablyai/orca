import { isRootAgentJournalItem } from '../../../../../src/shared/agent-session/journal/agent-session-journal-producer'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryResult
} from '../../../../../src/shared/agent-session/agent-session-wire'
import { isFinalAgentSessionReadRefusal } from '../../../../../src/shared/agent-session/failures/structured-agent-session-read-refusal'
import {
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  agentSessionReadFailureRefusal,
  callAgentSession
} from './mobile-structured-agent-session-rpc'
import type {
  OlderPageLoadResult,
  OlderPageReader
} from '../transcript/ingestion/use-mobile-older-page-loader'

export type MobileStructuredLoadEarlierOptions = {
  fromSequence?: number
}

export type MobileStructuredOlderPageOutcome =
  | 'applied'
  | 'unchanged'
  | 'exhausted'
  | 'failed'
  | 'superseded'

export async function loadMobileStructuredEarlierPages(args: {
  client: RpcClient | null
  sessionId: string | null
  sessionKey: string | null
  stateRef: { readonly current: StructuredAgentSessionState }
  apply: (action: StructuredAgentSessionAction) => void
  loadOlderPages: (reader: OlderPageReader) => Promise<OlderPageLoadResult>
  options?: MobileStructuredLoadEarlierOptions
}): Promise<MobileStructuredOlderPageOutcome> {
  const { client, sessionId, sessionKey, stateRef, apply, loadOlderPages, options } = args
  const fromSequence =
    typeof options?.fromSequence === 'number' &&
    Number.isSafeInteger(options.fromSequence) &&
    options.fromSequence > 0
      ? options.fromSequence
      : undefined
  const start = oldestStructuredAgentSessionCursor(stateRef.current)
  if (!client || !sessionId || !sessionKey || !stateRef.current.hasOlder || !start) {
    return 'exhausted'
  }
  if (fromSequence !== undefined && start.sequence <= fromSequence) {
    return 'unchanged'
  }
  let cursor = start
  // Track all heads produced during this tap while refs lag commits; any other head proves live trimming and restarts paging from the new boundary.
  let heads = new Set([start.sequence])
  let appliedAny = false
  let reachedEnd = false
  const intact = (): boolean => {
    const head = oldestStructuredAgentSessionCursor(stateRef.current)
    return head?.epoch === cursor.epoch && heads.has(head.sequence)
  }
  const step = await loadOlderPages(async ({ timeoutMs, isCurrent }) => {
    if (!intact()) {
      const head = oldestStructuredAgentSessionCursor(stateRef.current)
      if (!head) {
        reachedEnd = true
        return 'end'
      }
      cursor = head
      heads = new Set([head.sequence])
    }
    if (fromSequence !== undefined && cursor.sequence <= fromSequence) {
      return 'end'
    }
    let result: AgentSessionHistoryResult
    try {
      result = await callAgentSession<AgentSessionHistoryResult>(
        client,
        'agentSession.history',
        {
          sessionId,
          direction: 'before',
          cursor,
          limit: AGENT_SESSION_HISTORY_MAX_LIMIT,
          ...(fromSequence !== undefined ? { fromSequence } : {})
        },
        timeoutMs
      )
    } catch (error) {
      return isFinalAgentSessionReadRefusal(agentSessionReadFailureRefusal(error))
        ? 'unavailable'
        : 'failed'
    }
    if (!isCurrent() || !result.ok) {
      return 'end'
    }
    if (!intact()) {
      return 'drew-nothing'
    }
    const { page } = result
    apply({ type: 'older-page', requestedCursor: cursor, page })
    const oldest = page.items[0]
    if (oldest && oldest.sequence < cursor.sequence) {
      appliedAny = true
    }
    if (!page.hasOlder || !oldest) {
      reachedEnd = true
      return 'end'
    }
    heads.add(oldest.sequence)
    cursor = page.window.nextCursor
    if (fromSequence !== undefined && oldest.sequence <= fromSequence) {
      return 'drew'
    }
    // Subagent-only pages add no visible rows; keep paging until the reader has content or history ends.
    return page.items.some(isRootAgentJournalItem) ? 'drew' : 'drew-nothing'
  })
  if (step === 'superseded') {
    return 'superseded'
  }
  if (step === 'failed') {
    return 'failed'
  }
  if (step === 'unavailable') {
    return 'exhausted'
  }
  if (appliedAny) {
    return 'applied'
  }
  return reachedEnd ? 'exhausted' : 'unchanged'
}
