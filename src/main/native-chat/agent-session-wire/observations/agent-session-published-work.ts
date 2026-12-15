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
  | 'goalContinues'
  | 'viewKey'
  | 'workViewKey'
  | 'publishedSubmission'
  | 'restatedSubmissions'
  | 'requestProjection'
>

type PublishedWorkFields = Pick<
  AgentSessionHistoryPage,
  'latestTurn' | 'actionablePromptIds' | 'working' | 'goalContinues'
>

export function agentSessionPublishedPageWorkFields(
  page: Pick<
    AgentSessionHistoryPage,
    'latestTurn' | 'actionablePromptIds' | 'working' | 'goalContinues'
  >
): Partial<PublishedWorkFields> {
  return {
    ...(page.latestTurn !== undefined ? { latestTurn: page.latestTurn } : {}),
    ...(page.actionablePromptIds !== undefined
      ? { actionablePromptIds: page.actionablePromptIds }
      : {}),
    ...(page.working !== undefined ? { working: page.working } : {}),
    ...(page.goalContinues !== undefined ? { goalContinues: page.goalContinues } : {})
  }
}

function publishedWorkFields(
  latestTurn: AgentSessionHistoryPage['latestTurn'],
  work: AgentSessionPublishedWork
): PublishedWorkFields {
  const ids = work.actionablePromptIds()
  return {
    latestTurn: work.publishedLatestTurn(latestTurn ?? null),
    ...(Buffer.byteLength(JSON.stringify(ids)) <= 8 * 1024 ? { actionablePromptIds: ids } : {}),
    working: work.working(),
    goalContinues: work.goalContinues()
  }
}

export function agentSessionPublishedWorkFields(
  _journal: AgentSessionJournal,
  work: AgentSessionPublishedWork
): PublishedWorkFields {
  return publishedWorkFields(null, work)
}

/** Page-local effective values; off-page sends ride separately budgeted subscriber batches. */
export function withPublishedWork(
  page: AgentSessionHistoryPage,
  work: AgentSessionPublishedWork | undefined
): AgentSessionHistoryPage {
  if (!work) {
    return page
  }
  return {
    ...page,
    ...publishedWorkFields(page.latestTurn, work),
    submissions: page.submissions.map(work.publishedSubmission)
  }
}

export function withPublishedWorkResult(
  result: AgentSessionHistoryResult,
  work: AgentSessionPublishedWork | undefined
): AgentSessionHistoryResult {
  return work ? { ...result, page: withPublishedWork(result.page, work) } : result
}
