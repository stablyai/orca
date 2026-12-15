import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { StructuredAgentSessionObservedWork } from './structured-agent-session-observed-work'

/** Absent projection preserves legacy raw-turn behavior without current prompt IDs. */
export type AgentSessionPublishedWork = Pick<
  StructuredAgentSessionObservedWork,
  | 'publishedLatestTurn'
  | 'actionablePromptIds'
  | 'actionablePrompts'
  | 'working'
  | 'viewKey'
  | 'workViewKey'
  | 'requestProjection'
>

type PublishedWorkFields = Pick<
  AgentSessionHistoryPage,
  'latestTurn' | 'actionablePromptIds' | 'working'
>

function publishedWorkFields(
  latestTurn: AgentSessionHistoryPage['latestTurn'],
  work: AgentSessionPublishedWork
): PublishedWorkFields {
  const ids = work.actionablePromptIds()
  return {
    latestTurn: work.publishedLatestTurn(latestTurn ?? null),
    ...(Buffer.byteLength(JSON.stringify(ids)) <= 8 * 1024 ? { actionablePromptIds: ids } : {}),
    working: work.working()
  }
}

export function agentSessionPublishedWorkFields(
  _journal: AgentSessionJournal,
  work: AgentSessionPublishedWork
): PublishedWorkFields {
  return publishedWorkFields(null, work)
}

export function withPublishedWork(
  page: AgentSessionHistoryPage,
  work: AgentSessionPublishedWork | undefined
): AgentSessionHistoryPage {
  if (!work) {
    return page
  }
  return {
    ...page,
    ...publishedWorkFields(page.latestTurn, work)
  }
}

export function withPublishedWorkResult(
  result: AgentSessionHistoryResult,
  work: AgentSessionPublishedWork | undefined
): AgentSessionHistoryResult {
  return work ? { ...result, page: withPublishedWork(result.page, work) } : result
}
