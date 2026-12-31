import {
  AGENT_SESSION_HISTORY_DEFAULT_LIMIT,
  AGENT_SESSION_INITIAL_HISTORY_LIMIT
} from '#shared/agent-session/agent-session-history-limits'
import { agentSessionTranscriptRows } from '#shared/agent-session/conversation-context/agent-session-context-clear'
import { trimStructuredAgentSessionHistory } from '#shared/agent-session/view/live-read/structured-agent-session-history-retention'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { runningStructuredAgentSessionTurnId } from '#shared/agent-session/view/structured-agent-session-live-turn'
import { pendingStructuredSessionPrompts } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { isNativeChatOrcaCard } from '#shared/native-chat/native-chat-orca-card'
import { projectNativeChatTranscriptMessages } from '#shared/native-chat/transcript/native-chat-transcript-projection'
import { nativeChatRowRendersContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import { NATIVE_CHAT_INITIAL_LIMIT } from './native-chat-pagination'
import { retainedGraphBytes } from './retained-graph-bytes'
import { projectStructuredAgentSessionMessages } from './structured-agent-session-message-projection'
import { countsTowardInitialHistory } from './structured-agent-session-read-hydrate'
import type { StructuredAgentSessionReadSnapshot } from './structured-agent-session-read-owner-contract'

const MAX_KEPT_TAIL_BYTES = 512 * 1024
const SMALLER_TAILS = [20, 10, 4, 1]

function hasVisibleTranscript({ items, submissions }: StructuredAgentSessionState): boolean {
  const messages = projectStructuredAgentSessionMessages(
    agentSessionTranscriptRows(items),
    [],
    submissions
  )
  return projectNativeChatTranscriptMessages(messages).some(
    (row) => isNativeChatOrcaCard(row) || nativeChatRowRendersContent(row.blocks)
  )
}

/** The most own rows a chat left a while ago can keep, or null when reading it again shows more. */
export function pickKeptTail(
  snapshot: StructuredAgentSessionReadSnapshot,
  pageLimit: number,
  /** A bookmark waits above the end, so the tail must be the first page its restore counts from. */
  holdsPlace: boolean
): { ownLimit: number; bytes: number } | null {
  const { state } = snapshot
  if (state.status !== 'ready' || state.cursor === null) {
    return null
  }
  const olderHost = state.latestTurn === undefined && state.working === undefined
  const firstPage = olderHost ? NATIVE_CHAT_INITIAL_LIMIT : AGENT_SESSION_INITIAL_HISTORY_LIMIT
  const limits = holdsPlace
    ? [firstPage]
    : [
        Math.max(AGENT_SESSION_HISTORY_DEFAULT_LIMIT, pageLimit),
        AGENT_SESSION_HISTORY_DEFAULT_LIMIT,
        ...SMALLER_TAILS
      ]
  const runningTurn = runningStructuredAgentSessionTurnId(state)
  const oldestPrompt =
    state.currentRequests === undefined
      ? pendingStructuredSessionPrompts({
          journalItems: state.items,
          actionablePromptIds: state.actionablePromptIds
        })[0]
      : undefined
  for (const ownLimit of limits) {
    const tail = trimStructuredAgentSessionHistory(state, ownLimit)
    if (holdsPlace && tail.hasOlder) {
      const rows = olderHost ? tail.items.filter(countsTowardInitialHistory) : tail.items
      if (rows.length < firstPage) {
        return null
      }
    }
    // A resume reads no history, so what only the rows say must be in them.
    if (
      (runningTurn !== null && runningStructuredAgentSessionTurnId(tail) !== runningTurn) ||
      (oldestPrompt && !tail.items.includes(oldestPrompt))
    ) {
      return null
    }
    const bytes = retainedGraphBytes({ ...snapshot, state: tail }, MAX_KEPT_TAIL_BYTES)
    if (bytes <= MAX_KEPT_TAIL_BYTES) {
      // Rows that draw nothing leave no way to page back.
      return hasVisibleTranscript(tail) ? { ownLimit, bytes } : null
    }
  }
  return null
}
