import { expect, it, vi } from 'vitest'
import { writeJournalAutomaticSubmission } from './journal-sql-automatic-submission'
import type { JournalWriterCommand } from '../writing/journal-writer-command'

const command = (picks?: { owner: string }) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loop reads only facts.automatic.selection.picks; the writer is a fake.
  ({
    target: { sessionId: 'chat', epoch: 'epoch' },
    operation: { kind: 'automatic-submission', clientMessageId: 'c', fence: 1 },
    facts: { automatic: { selectionNow: 0, selection: picks ? { picks } : {} } }
  }) as unknown as JournalWriterCommand

// #56507: the chat's owed work is read only when the writer reaches a card picked for another agent.
it('asks whether the chat owes work only when a pick comes up, then retries with the answer', async () => {
  const owedWork = vi.fn(async () => true)
  const seen: unknown[] = []
  const results = [{ kind: 'needs-owed-work' }, { kind: 'waiting' }]
  const writer = {
    write: vi.fn(async (sent: JournalWriterCommand) => {
      seen.push(sent.facts?.automatic?.selection.picks)
      return { value: results.shift() }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loop calls only write and reads value.kind.
  await writeJournalAutomaticSubmission(writer as never, command({ owner: 'claude' }), { owedWork })
  expect(owedWork).toHaveBeenCalledTimes(1)
  expect(seen).toEqual([{ owner: 'claude' }, { owner: 'claude', owes: true }])

  owedWork.mockClear()
  const plain = { write: vi.fn(async () => ({ value: { kind: 'waiting' } })) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loop calls only write and reads value.kind.
  await writeJournalAutomaticSubmission(plain as never, command({ owner: 'claude' }), { owedWork })
  expect(owedWork).not.toHaveBeenCalled()
})
