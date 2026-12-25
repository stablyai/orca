import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalQuestionItem,
  AgentJournalResolution
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { runJournalTransaction } from '../database/journal-database'
import { applyJournalDomainItem } from './journal-domain-item'
import { applyJournalDomainPromptMutation } from './journal-domain-prompt-mutation'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { journalDomainTimelineReads } from '../chat-reads/journal-domain-timeline-reads'
import type { JournalPromptMutationInput } from '../journal-store-contracts'

const target = { sessionId: 'chat', epoch: 'epoch' }
const identity = { provider: 'claude', sessionId: 'chat', uuid: 'ask' } as const
const itemId = agentJournalItemKey(identity)
const options = { turnScope: { kind: 'thread' }, fence: 1 } as const
const dismissal: AgentJournalResolution = {
  state: 'cancelled',
  selectedOptionId: null,
  resolvedBy: 'client',
  resolvedAt: 2,
  cancelCause: 'dismissed'
}

const asked: AgentJournalQuestionItem = {
  kind: 'question',
  question: 'Which branch?',
  options: [{ id: 'main', label: 'main' }],
  resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
}
const providerCancel = (cancelCause: 'aborted' | 'dismissed'): AgentJournalResolution => ({
  state: 'cancelled',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null,
  cancelCause
})

let directory = ''
let db: Database

function write(body: AgentJournalQuestionItem): void {
  runJournalTransaction(db, () =>
    applyJournalDomainItem(db, target, { kind: 'item', identity, body, options }, 1)
  )
}

function mutate(input: Omit<JournalPromptMutationInput, 'itemId' | 'options'>): void {
  runJournalTransaction(db, () =>
    applyJournalDomainPromptMutation(db, target, { itemId, options, ...input }, 3)
  )
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-prompt-mutation-'))
  db = new Database(join(directory, 'journal.sqlite'))
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`).run()
  write(asked)
  write({ ...asked, resolution: providerCancel('aborted') })
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

const resolution = () => journalDomainTimelineReads(db, target).item(itemId)?.body

it("lets a card Cancel's dismissal replace the cancellation its own Stop caused", () => {
  runJournalTransaction(db, () =>
    applyJournalDomainPromptMutation(
      db,
      target,
      { itemId, expectedRevision: 1, resolution: dismissal, options, replacesProviderCancel: true },
      3
    )
  )
  expect(resolution()).toMatchObject({ resolution: dismissal })
})

it('keeps the first cancellation for any other dismissal', () => {
  runJournalTransaction(db, () =>
    applyJournalDomainPromptMutation(
      db,
      target,
      { itemId, expectedRevision: 1, resolution: dismissal, options },
      3
    )
  )
  expect(resolution()).toMatchObject({ resolution: { resolvedBy: null, cancelCause: 'aborted' } })
})

it("records who cancelled a card the provider already closed as dismissed (Codex's Cancel)", () => {
  write({ ...asked, resolution: providerCancel('dismissed') })
  mutate({ expectedRevision: 1, resolution: dismissal, replacesProviderCancel: true })
  expect(resolution()).toMatchObject({ resolution: dismissal })
})

it('never lets the replace flag turn a provider cancellation into an answer', () => {
  const answer: AgentJournalResolution = {
    state: 'resolved',
    selectedOptionId: 'main',
    resolvedBy: 'client',
    resolvedAt: 2
  }
  expect(() =>
    mutate({ expectedRevision: 2, resolution: answer, replacesProviderCancel: true })
  ).toThrow()
  expect(resolution()).toMatchObject({ resolution: providerCancel('aborted') })
})
