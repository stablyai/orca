// Which refused model a chat still waits on: a message after it, or Orca carrying it on, settles it.

import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { isAgentSessionUpdateNote } from '../lifecycle/stopping/agent-session-restart-continuation'
import { agentJournalSubmissionReturnedToCard } from '../requests/agent-session-queued-submission'
import { readWholeAgentSessionFailureFact } from './agent-session-failure'
import { isStructuredAgentSessionStartFailureRow } from './structured-agent-session-start-failure-row-key'
import { ownCliTooOld, type OwnCliTooOld } from './agent-session-model-failure-words'

type AgentSessionRefusedModel = {
  /** The failure row of a refused turn, or the message the agent never got. */
  rowId: string
  tooOld: OwnCliTooOld
  turnItemId?: string
  /** Set for a message the agent never got. */
  clientMessageId?: string
  /** The host's row saying why that message never went; the message says it instead. */
  reasonRowId?: string
}

type AgentSessionRefusedModels = {
  waiting: AgentSessionRefusedModel | null
  passed: readonly AgentSessionRefusedModel[]
}

const NONE: AgentSessionRefusedModels = { waiting: null, passed: [] }

/** A person's own message: the only kind the host sends again, and that shows its refusal itself. */
export function agentSessionMessageSendsAgain(body: AgentJournalMessageItem): boolean {
  return !body.from && !body.origin && !body.command
}

export function agentSessionRefusedModels(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): AgentSessionRefusedModels {
  const unsent = new Map<string, AgentSessionRefusedModel>()
  const returned = new Set<string>()
  for (const submission of submissions) {
    if (submission.dispatchState !== 'rejected') {
      continue
    }
    const { clientMessageId } = submission
    const rowId = agentJournalSubmissionKey(clientMessageId)
    const tooOld = ownCliTooOld(readWholeAgentSessionFailureFact(submission.rejection))
    if (agentJournalSubmissionReturnedToCard(submission)) {
      returned.add(rowId)
    } else if (tooOld) {
      unsent.set(rowId, { rowId, tooOld, clientMessageId })
    }
  }
  const passed: AgentSessionRefusedModel[] = []
  const chat: { waiting: AgentSessionRefusedModel | null } = { waiting: null }
  const next = (refused: AgentSessionRefusedModel | null) => {
    if (chat.waiting) {
      passed.push(chat.waiting)
    }
    chat.waiting = refused
  }
  for (const item of items) {
    const { body, itemId, turnScope } = item
    if (body.kind === 'message') {
      if (body.role === 'user' && isRootAgentJournalItem(item) && !returned.has(itemId)) {
        next((agentSessionMessageSendsAgain(body) && unsent.get(itemId)) || null)
      }
    } else if (body.kind === 'status') {
      const tooOld = body.failure && ownCliTooOld(readWholeAgentSessionFailureFact(body.failure))
      if (
        tooOld &&
        chat.waiting?.clientMessageId &&
        isStructuredAgentSessionStartFailureRow(itemId)
      ) {
        chat.waiting = { ...chat.waiting, reasonRowId: itemId }
      } else if (tooOld) {
        next({
          rowId: itemId,
          tooOld,
          ...(turnScope?.kind === 'turn' ? { turnItemId: turnScope.turnItemId } : {})
        })
      } else if (isAgentSessionUpdateNote(body.text)) {
        next(null)
      }
    }
  }
  return chat.waiting || passed.length > 0 ? { waiting: chat.waiting, passed } : NONE
}

/** Reads one chat's refusals, keeping the last answer while a row change leaves them the same. */
export function createAgentSessionRefusedModelsReader(): typeof agentSessionRefusedModels {
  let last = NONE
  return (items, submissions) => {
    const next = agentSessionRefusedModels(items, submissions)
    if (next !== last && JSON.stringify(next) !== JSON.stringify(last)) {
      last = next
    }
    return last
  }
}

/** The rows these refusals leave out of the transcript: passed ones, and reasons their message says. */
export function agentSessionRefusedModelHiddenRows({
  waiting,
  passed
}: AgentSessionRefusedModels): string[] {
  return [
    ...passed.flatMap((one) => (one.clientMessageId ? [] : [one.rowId])),
    ...[...passed, waiting].flatMap((one) => one?.reasonRowId ?? [])
  ]
}
