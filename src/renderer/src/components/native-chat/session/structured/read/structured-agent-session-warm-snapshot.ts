import { AGENT_SESSION_INITIAL_HISTORY_LIMIT } from '../../../../../../../shared/agent-session/agent-session-wire'
import { agentSessionTranscriptRows } from '../../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { currentRequestsState } from '../../../../../../../shared/agent-session/requests/agent-session-current-requests'
import { trimStructuredAgentSessionHistory } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-history-retention'
import type { StructuredAgentSessionState } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { runningStructuredAgentSessionTurnId } from '../../../../../../../shared/agent-session/view/structured-agent-session-live-turn'
import { pendingStructuredSessionPrompts } from '../../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { isNativeChatOrcaCard } from '../../../../../../../shared/native-chat/native-chat-orca-card'
import { projectNativeChatTranscriptMessages } from '../../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { nativeChatRowRendersContent } from '../../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { projectStructuredAgentSessionMessages } from '../../../conversation/projection/structured-agent-session-message-projection'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../../../viewport/history/native-chat-pagination'
import { countsTowardInitialHistory } from './structured-agent-session-read-hydrate'
import type {
  StructuredAgentSessionReadSnapshot,
  WarmReadSnapshot
} from './structured-agent-session-read-owner-contract'

export const MAX_WARM_SNAPSHOT_ENTRY_BYTES = 512 * 1024
const WARM_SNAPSHOT_OWN_ITEM_STEPS = [40, 20, 10, 4, 1] as const

/** Charge the entire retained graph, including nested tool data and roster keys. */
function measureWarmReadSnapshot(
  snapshot: StructuredAgentSessionReadSnapshot,
  maxBytes: number
): number {
  const seen = new WeakSet<object>()
  const pending: unknown[] = [snapshot]
  let bytes = 0
  while (pending.length > 0 && bytes <= maxBytes) {
    const value = pending.pop()
    bytes += 8
    if (typeof value === 'string') {
      bytes += value.length * 2 + 16
    } else if (value !== null && typeof value === 'object' && !seen.has(value)) {
      seen.add(value)
      bytes += 48
      if (ArrayBuffer.isView(value)) {
        pending.push(value.buffer)
      } else if (value instanceof ArrayBuffer) {
        bytes += value.byteLength
      } else if (value instanceof Map) {
        for (const [key, entry] of value) {
          bytes += 16
          pending.push(key, entry)
        }
      } else if (Array.isArray(value) || value instanceof Set) {
        for (const entry of value) {
          pending.push(entry)
        }
      } else {
        for (const [key, entry] of Object.entries(value)) {
          bytes += key.length * 2
          pending.push(entry)
        }
      }
    }
  }
  return bytes
}

function warmTranscript(state: StructuredAgentSessionState): StructuredAgentSessionState {
  return {
    epoch: state.epoch,
    cursor: state.cursor,
    fence: state.fence,
    items: state.items,
    submissions: state.submissions,
    retainedOwnItemLimit: state.retainedOwnItemLimit,
    retainedItemCap: state.retainedItemCap,
    hasOlder: state.hasOlder,
    status: state.status,
    hostClock: state.hostClock,
    subagentRoster: state.subagentRoster,
    latestTurn: state.latestTurn,
    unloadedTurns: state.unloadedTurns,
    ...currentRequestsState(state),
    actionablePromptIds: state.actionablePromptIds,
    working: state.working,
    backgroundTasks: state.backgroundTasks,
    unloadedTurnRevisions: state.unloadedTurnRevisions
  }
}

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

export function buildCompactWarmReadSnapshot(
  current: StructuredAgentSessionReadSnapshot,
  maxBytes = MAX_WARM_SNAPSHOT_ENTRY_BYTES
): WarmReadSnapshot | null {
  const { state, providerSession, preserveInitialPage } = current
  if (
    state.status !== 'ready' ||
    state.error !== undefined ||
    state.readRefusal !== undefined ||
    state.epoch === null ||
    state.cursor === null
  ) {
    return null
  }
  const runningTurn = runningStructuredAgentSessionTurnId(state)
  const oldestPrompt =
    state.currentRequests === undefined
      ? pendingStructuredSessionPrompts({
          journalItems: state.items,
          actionablePromptIds: state.actionablePromptIds
        })[0]
      : undefined
  let withoutProvider: WarmReadSnapshot | null = null
  // A shorter tail would put bookmarks beyond the three-page restore budget. Prefer cold hydration.
  const legacy = state.latestTurn === undefined && state.working === undefined
  const initialLimit = legacy ? NATIVE_CHAT_INITIAL_LIMIT : AGENT_SESSION_INITIAL_HISTORY_LIMIT
  const steps = preserveInitialPage ? [initialLimit] : WARM_SNAPSHOT_OWN_ITEM_STEPS
  for (const ownLimit of steps) {
    const trimmed = trimStructuredAgentSessionHistory(state, ownLimit)
    if (preserveInitialPage && trimmed.hasOlder) {
      const restored = legacy ? trimmed.items.filter(countsTowardInitialHistory) : trimmed.items
      if (restored.length < ownLimit) {
        return null
      }
    }
    // Cursor resume skips hydration, so older hosts need the running turn and pending prompts in the tail.
    if (
      (runningTurn !== null && runningStructuredAgentSessionTurnId(trimmed) !== runningTurn) ||
      (oldestPrompt && !trimmed.items.includes(oldestPrompt))
    ) {
      break
    }
    const candidate: StructuredAgentSessionReadSnapshot = {
      state: warmTranscript(trimmed),
      loadingOlder: false,
      olderHistoryGeneration: current.olderHistoryGeneration,
      initialHistoryAutoLoad: current.initialHistoryAutoLoad,
      preserveInitialPage,
      current: false
    }
    const complete = providerSession ? { ...candidate, providerSession } : candidate
    // Resuming into a placeholder would leave no way to page back into history.
    const bytes = measureWarmReadSnapshot(complete, maxBytes)
    if (bytes <= maxBytes) {
      return hasVisibleTranscript(trimmed) ? { snapshot: complete, bytes } : withoutProvider
    }
    if (providerSession && !withoutProvider) {
      const candidateBytes = measureWarmReadSnapshot(candidate, maxBytes)
      if (candidateBytes <= maxBytes && hasVisibleTranscript(trimmed)) {
        withoutProvider = { snapshot: candidate, bytes: candidateBytes }
      }
    }
  }
  // Without the roster, a resumed subagent view cannot find its off-page spawn.
  return withoutProvider
}
