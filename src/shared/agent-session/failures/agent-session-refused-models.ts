// Which refused model a chat still waits on: a message after it, or Orca carrying it on, settles it.

import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '../lifecycle/records/agent-session-turn-record'
import { isAgentSessionUpdateNote } from '../lifecycle/stopping/agent-session-restart-continuation'
import { agentJournalSubmissionReturnedToCard } from '../requests/agent-session-queued-submission'
import { revisedInPlace } from '../view/revised-in-place-lists'
import { rowsBesideStreamedText } from '../view/structured-agent-session-streamed-text-rows'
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
  /** Orca's request to go on is on its way; the chat says so once the agent has it. */
  goingOn?: true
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
  const undelivered = new Set<string>()
  for (const submission of submissions) {
    const { clientMessageId, dispatchState } = submission
    if (dispatchState !== 'rejected' && dispatchState !== 'unknown') {
      continue
    }
    const rowId = agentJournalSubmissionKey(clientMessageId)
    undelivered.add(rowId)
    if (dispatchState !== 'rejected') {
      continue
    }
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
    if (chat.waiting?.goingOn && showsAgentWent(item)) {
      next(null)
    }
    if (body.kind === 'message') {
      if (body.role !== 'user' || !isRootAgentJournalItem(item) || returned.has(itemId)) {
        continue
      }
      if (
        body.origin === 'restart-continuation' &&
        chat.waiting?.turnItemId &&
        !undelivered.has(itemId)
      ) {
        chat.waiting = { ...chat.waiting, goingOn: true }
      } else {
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

/** The agent worked after Orca's request, even if no line ever says it was asked. */
function showsAgentWent(item: AgentJournalRenderItem): boolean {
  const { body } = item
  if (!isRootAgentJournalItem(item) || (body.kind === 'message' && body.role === 'user')) {
    return false
  }
  const turn = readAgentJournalTurn(body)
  return turn ? turn.state !== 'running' : body.kind !== 'status'
}

/** Reads one chat's refusals, looking only at the rows a revision replaced, and keeping the last
 *  answer while they are the same. */
export function createAgentSessionRefusedModelsReader(): typeof agentSessionRefusedModels {
  let last: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
    answer: AgentSessionRefusedModels
  } | null = null
  return (items, submissions) => {
    if (
      last?.submissions === submissions &&
      (last.items === items ||
        (!last.answer.waiting?.goingOn && revisesNoRefusal(items, last.items)))
    ) {
      last.items = items
      return last.answer
    }
    const next = agentSessionRefusedModels(items, submissions)
    const answer = last && sameRefusals(next, last.answer) ? last.answer : next
    last = { items, submissions, answer }
    return answer
  }
}

/** `next` is `last` with only rows replaced that neither refuse a model nor pass a refusal. */
function revisesNoRefusal(
  next: readonly AgentJournalRenderItem[],
  last: readonly AgentJournalRenderItem[]
): boolean {
  const revision = revisedInPlace(next)
  return (
    revision !== undefined &&
    rowsBesideStreamedText(revision.from) === last &&
    revision.at.every((index) => !mayRefuse(revision.from[index]) && !mayRefuse(next[index]))
  )
}

function mayRefuse(item: AgentJournalRenderItem | undefined): boolean {
  const body = item?.body
  return body?.kind === 'message'
    ? body.role === 'user'
    : body?.kind === 'status' && (body.failure !== undefined || isAgentSessionUpdateNote(body.text))
}

function sameRefusals(a: AgentSessionRefusedModels, b: AgentSessionRefusedModels): boolean {
  return (
    sameRefusal(a.waiting, b.waiting) &&
    a.passed.length === b.passed.length &&
    a.passed.every((one, index) => sameRefusal(one, b.passed[index]!))
  )
}

function sameRefusal(a: AgentSessionRefusedModel | null, b: AgentSessionRefusedModel | null) {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.rowId === b.rowId &&
      a.turnItemId === b.turnItemId &&
      a.clientMessageId === b.clientMessageId &&
      a.reasonRowId === b.reasonRowId &&
      a.goingOn === b.goingOn &&
      a.tooOld.agent === b.tooOld.agent &&
      a.tooOld.model === b.tooOld.model &&
      a.tooOld.minVersion === b.tooOld.minVersion)
  )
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
