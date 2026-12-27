import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { JournalCurrentWorkAuthority } from '../status/journal-observer-read'
import { JournalIndeterminateWriteError, JournalSqlOwner } from '../journal-sql-owner'
import { SqlAgentSessionJournal } from '../store/journal-sql-store'

const IDENTITY = {
  sessionId: '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f',
  workspaceId: 'workspace-1',
  hostId: 'local',
  agent: 'claude' as const,
  providerHandle: claudeProviderHandle('thread-1', null)
}
let root: string | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestAgentSessionRecordStores()
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

type Move = (journal: SqlAgentSessionJournal) => Promise<unknown>

const append: Move = (journal) =>
  journal.appendItem(
    { provider: 'claude', sessionId: IDENTITY.sessionId, uuid: 'answer-1' },
    {
      kind: 'message',
      role: 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: 'saved' }]
    },
    { fence: 1, ownerFence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )

/** A chat whose next commit lands on disk while `acknowledge` decides what its handle hears. */
async function openWithHeldAcknowledgement(acknowledge: () => Promise<void>, move = append) {
  root = mkdtempSync(join(tmpdir(), 'orca-journal-lost-ack-'))
  const database = await openTestAgentSessionDatabase(root)
  const journal = await SqlAgentSessionJournal.open({ database, identity: IDENTITY })
  // Only a cleared context can be rewound.
  await journal.write({
    kind: 'context-clear',
    boundary: { operationId: 'clear-1', afterFence: 1, clearedAt: 1 }
  })
  const landed = Promise.withResolvers<void>()
  const write = JournalSqlOwner.prototype.write
  vi.spyOn(JournalSqlOwner.prototype, 'write').mockImplementationOnce(async function (
    this: JournalSqlOwner,
    command
  ) {
    const commit = await write.call(this, command)
    landed.resolve()
    await acknowledge()
    return commit
  })
  const moved = move(journal)
  // The caller settles it; a rejection before then is expected.
  moved.catch(() => {})
  // A move the writer refuses fails here instead of never landing.
  await Promise.race([landed.promise, moved])
  return { journal, moved }
}

const authority = (journal: SqlAgentSessionJournal) => (): JournalCurrentWorkAuthority => ({
  handle: journal.observationHandle(),
  record: null,
  child: null,
  handingOver: [],
  continuingUnadmitted: [],
  finalizing: [],
  openedThrough: journal.openingCursor(),
  operationalRevision: 0
})

/** Runs `act` as work read number `nth` starts, every read before it found ahead of the handle. */
function onWorkRead(journal: SqlAgentSessionJournal, nth: number, act: () => void): void {
  const work = journal.reads.work
  let reads = 0
  vi.spyOn(journal.reads, 'work').mockImplementation((input, options) => {
    reads += 1
    if (reads === nth) {
      act()
    }
    return work(input, options)
  })
}

it('fails a work read once a landed commit can never be acknowledged, instead of retrying forever', async () => {
  const { journal, moved } = await openWithHeldAcknowledgement(async () => {
    throw new JournalIndeterminateWriteError('writer exited before acknowledgement')
  })
  await expect(moved).rejects.toBeInstanceOf(JournalIndeterminateWriteError)
  // Ends the endless retry this guards against, so a regression fails at once.
  const retried = new AbortController()
  onWorkRead(journal, 2, () => retried.abort(new Error('read again')))

  await expect(
    journal.readWork(authority(journal), { kind: 'state' }, retried.signal)
  ).rejects.toMatchObject({ code: 'journal_position_lost' })
})

it.each<[string, Move]>([
  ['an append', append],
  [
    'an imported history',
    (journal) =>
      journal.write({ kind: 'epoch-replace', reason: 'legacy_import', fence: 1, items: [] })
  ],
  [
    'a rewind',
    (journal) =>
      journal.write({ kind: 'context-rewind', floor: journal.cursor(), fence: 1, items: [] })
  ]
])('keeps reading however late %s is acknowledged', async (_name, move) => {
  const acknowledged = Promise.withResolvers<void>()
  const { journal, moved } = await openWithHeldAcknowledgement(() => acknowledged.promise, move)
  const before = [journal.cursor(), journal.physicalCursor()]
  onWorkRead(journal, 20, () => acknowledged.resolve())

  const work = journal.readWork(authority(journal), { kind: 'state' })
  await expect(work.finally(acknowledged.resolve)).resolves.toMatchObject({ kind: 'state' })
  await moved
  expect([journal.cursor(), journal.physicalCursor()]).not.toEqual(before)
})
