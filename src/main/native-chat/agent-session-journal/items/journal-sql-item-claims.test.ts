import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  AgentSessionAttachmentExpiredError,
  ensureAgentSessionAttachmentClaimTables
} from '../../agent-session-attachments/agent-session-attachment-claims'
import { agentSessionAttachmentStoreRoot } from '../../agent-session-attachments/agent-session-attachment-references'
import { claimJournalSqlItemInputs } from './journal-sql-item-claims'
import { storedItemBody } from '../durable-rows/journal-storage-schema'
import { storageVerdict, strictStorage } from '../durable-rows/journal-storage-strict'
import type { JournalWriterCommand } from '../writing/journal-writer-command'
import type { JournalWriterPublication } from '../writing/journal-writer-changes'

const STORED = '0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01'
const GONE = '7c2d9e10-3f4a-4b5c-8d6e-2f1a0b9c8d02'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function answerWith(stateDirectory: string, uploadId: string): JournalWriterCommand {
  const path = join(agentSessionAttachmentStoreRoot(stateDirectory), uploadId, 'shot.png')
  const command = {
    target: { sessionId: 'session-1' },
    operation: {
      kind: 'prompt-mutate',
      input: {
        itemId: 'item-1',
        expectedRevision: 1,
        kind: 'question',
        resolution: {
          state: 'resolved',
          selectedOptionId: null,
          answers: [{ questionId: 'q1', optionIds: [], attachments: [path] }],
          resolvedBy: null,
          resolvedAt: 1
        },
        options: {}
      }
    },
    savedAt: 1
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claim reads only these fields of the command.
  return command as unknown as JournalWriterCommand
}

// Without the claim, the sweep deletes an upload only an answer names while the agent still reads it.
it("claims an answer's uploaded file for its chat, and refuses one no longer stored", () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), 'orca-answer-claims-'))
  roots.push(stateDirectory)
  const upload = join(agentSessionAttachmentStoreRoot(stateDirectory), STORED)
  mkdirSync(upload, { recursive: true })
  writeFileSync(join(upload, 'shot.png'), 'png')
  const db = new Database(':memory:')
  ensureAgentSessionAttachmentClaimTables(db)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claim reads only the publication's items.
  const publication = { items: [] } as unknown as JournalWriterPublication

  claimJournalSqlItemInputs(db, stateDirectory, answerWith(stateDirectory, STORED), publication)
  expect(
    db.prepare('SELECT upload_id, session_id FROM agent_session_attachment_claims').all()
  ).toEqual([{ upload_id: STORED, session_id: 'session-1' }])
  expect(() =>
    claimJournalSqlItemInputs(db, stateDirectory, answerWith(stateDirectory, GONE), publication)
  ).toThrow(AgentSessionAttachmentExpiredError)
  db.close()
})

// Storage refuses undeclared keys, so a typed field or an answer's files must not fail the write.
it('stores a question whose field takes a typed value and whose answer carries files', () => {
  const body = {
    kind: 'question',
    question: 'How many?',
    options: [],
    questions: [
      {
        id: 'q1',
        question: 'How many?',
        multiSelect: false,
        options: [],
        freeTextQuestionId: 'q1',
        freeTextInput: { typedValue: true }
      },
      { id: 'q2', question: 'Show me', multiSelect: false, options: [], freeTextQuestionId: 'q2' }
    ],
    resolution: {
      state: 'resolved',
      selectedOptionId: null,
      answers: [
        { questionId: 'q1', optionIds: [], other: '3' },
        { questionId: 'q2', optionIds: [], attachments: ['/host/shot.png'] }
      ],
      resolvedBy: null,
      resolvedAt: 1
    }
  }
  expect(storageVerdict(strictStorage(storedItemBody), body)).toBe('stored')
})
