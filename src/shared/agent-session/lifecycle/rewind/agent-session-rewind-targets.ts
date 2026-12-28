import { AGENT_SESSION_FORKED_FROM_PRESENTATION } from '../records/agent-session-fork'
import { isAgentSessionRewindTarget, savedRewindKeys } from './agent-session-rewind'
import { readAgentJournalTurn } from '../records/agent-session-turn-record'
import { dispatchWasWithdrawn } from '../../requests/structured-agent-session-dispatch-rejection'
import { readAgentSessionFailureFact } from '../../failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../journal/agent-session-journal-item-key'
import type { StructuredAgentSessionState } from '../../view/live-read/structured-agent-session-reducer'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import {
  agentSessionContextFloorSequence,
  isAgentSessionContextClear
} from '../../conversation-context/agent-session-context-clear'

/** User messages past `floor` the host can rewind to; a native rewind needs each message's provider id. */
export function agentSessionRewindTargetIds(
  {
    items,
    submissions
  }: Pick<StructuredAgentSessionState, 'submissions'> & {
    items: readonly AgentJournalRenderItem[]
  },
  floor: number,
  portable = false
): ReadonlySet<string> {
  const openers = turnOpeners(items)
  const openerFor = (turn: string): string | undefined => openers.get(turn)
  const keys = savedRewindKeys(submissions)
  const submissionFor = new Map(
    submissions.map((s) => [agentJournalSubmissionKey(s.clientMessageId), s])
  )
  return new Set(
    items
      .filter((item) => {
        const submission = submissionFor.get(item.itemId)
        return (
          item.sequence > floor &&
          isAgentSessionRewindTarget(item, openerFor) &&
          (portable
            ? !keys.omitted.has(item.itemId) || withdrawnUnwrittenRejection(submission)
            : !keys.hasSubmission(item.itemId) || keys.nativeIdentity(item.itemId) !== null)
        )
      })
      .map((item) => item.itemId)
  )
}

function withdrawnUnwrittenRejection(submission: AgentJournalSubmission | undefined): boolean {
  return (
    submission?.dispatchState === 'rejected' &&
    dispatchWasWithdrawn(submission) &&
    !submission.answeredInTurn &&
    readAgentSessionFailureFact(submission.rejection)?.neverReachedAgent === true
  )
}

function turnOpeners(items: readonly AgentJournalRenderItem[]): Map<string, string> {
  const openers = new Map<string, string>()
  for (const item of items) {
    const opener = readAgentJournalTurn(item.body)?.userItemId
    if (opener) {
      openers.set(item.itemId, opener)
    }
  }
  return openers
}

/** Rewind stays after inherited history, the latest /clear and the host's context floor. */
export function agentSessionRewindContextFloor(
  state: Pick<StructuredAgentSessionState, 'epoch'> & { items: readonly AgentJournalRenderItem[] },
  contextFloor: AgentJournalCursor | undefined
): number {
  let floor = agentSessionContextFloorSequence(contextFloor, state.epoch)
  for (const item of state.items) {
    if (
      isAgentSessionContextClear(item.body) ||
      (item.body.kind === 'status' &&
        item.body.presentation === AGENT_SESSION_FORKED_FROM_PRESENTATION)
    ) {
      floor = Math.max(floor, item.sequence)
    }
  }
  return floor
}
