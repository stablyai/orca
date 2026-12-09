import { recordUnmeteredBotBudgetSubmission } from './bot-budget-unmetered-admission'
import type Database from '../../sqlite/sync-database'
import type {
  JournalDomainSubmissionFacts,
  JournalDomainSubmissionTarget
} from './journal-domain-submission-records'
import type { JournalSubmissionInput } from './journal-store-contracts'
import { readAgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { isStructuredAgentSessionCommandEntry } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import { requireBotBudgetAdmission } from './bot-budget-admission'
import { recordBotBudgetAdmission } from './bot-budget-turn-ownership'

function selection(input: JournalSubmissionInput, facts: JournalDomainSubmissionFacts) {
  return {
    provider: input.targetSelection?.agent ?? facts.identity.agent,
    model:
      input.targetSelection?.options?.model ??
      readAgentSessionExecutionOptions(input.options)?.model ??
      null
  }
}

export function checkBotBudgetSubmission(
  db: Database.Database,
  input: JournalSubmissionInput,
  facts: JournalDomainSubmissionFacts,
  now: number
): void {
  requireBotBudgetAdmission(db, {
    owner: facts.botUsageOwner,
    sessionId: facts.identity.sessionId,
    now: facts.budgetDecisionAt ?? now,
    ...selection(input, facts),
    ...(isStructuredAgentSessionCommandEntry(input.body) ? { model: null } : {})
  })
}

export function checkBotBudgetAutomatedSend(
  db: Database.Database,
  input: JournalSubmissionInput,
  facts: JournalDomainSubmissionFacts,
  now: number
): void {
  if (input.body.kind === 'message' && input.body.origin === 'automation-run') {
    checkBotBudgetSubmission(db, input, facts, now)
  }
}

export function recordBotBudgetSubmission(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  input: JournalSubmissionInput,
  facts: JournalDomainSubmissionFacts,
  sequence: number,
  now: number
): void {
  recordUnmeteredBotBudgetSubmission(
    db,
    target.sessionId,
    facts.botUsageOwner,
    facts.budgetDecisionAt ?? now
  )
  recordBotBudgetAdmission(db, {
    ...target,
    sequence,
    fence: input.fence,
    messageId: input.clientMessageId,
    now: facts.budgetDecisionAt ?? now,
    owner: facts.botUsageOwner,
    ...selection(input, facts),
    ...(isStructuredAgentSessionCommandEntry(input.body) ? { model: null } : {})
  })
}
