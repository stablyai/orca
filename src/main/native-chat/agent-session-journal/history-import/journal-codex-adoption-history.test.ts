import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CODEX_CLI_CONVERSATIONS } from '../../../codex/history/journal-views/codex-cli-conversations'
import { refreshImportedCodexHistory } from '../../../codex/history/journal-views/codex-imported-history-refresh'
import { chat } from '../../../codex/structured/threads/codex-thread-catch-up-contract-test-fixture'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { readTestJournalItems } from '../journal-observation.test-support'
import { writeCodexHistoryFixture } from './codex-history-test-fixture'
import {
  importLegacyTranscriptIntoJournal,
  prepareLegacyTranscriptImport
} from './journal-legacy-import'

vi.mock('../../../foreign-sqlite-readers/codex-rollout-reader-client', async () => {
  const { readCodexRollout } = await import('../../../foreign-sqlite-readers/readers/codex-rollout')
  return { readIndexedCodexRollout: async (home: string, id: string) => readCodexRollout(home, id) }
})

const PARENT = '01a17c7f-6f58-7a73-b87a-a8702ff2da17'
const CHILD = '01a17c81-30d1-72f0-b84e-002ddfe6fd47'
const MIDDLE = '01a17c80-30d1-72f0-b84e-002ddfe6fd47'
let root: string
beforeEach(async () => {
  const account = await mkdtemp(join(tmpdir(), 'orca-codex-lineage-'))
  root = join(account, 'sessions')
  await mkdir(root)
  await mkdir(join(account, 'archived_sessions'))
})
afterEach(async () => {
  await rm(dirname(root), { recursive: true, force: true })
})

function adoptionLookup() {
  const importer = CODEX_CLI_CONVERSATIONS.transcriptImport
  if (!importer) {
    throw new Error('Codex transcript import is unavailable')
  }
  const lookup = () =>
    importer.findTranscript({
      store: root,
      providerSessionId: PARENT,
      launchEnv: {},
      workspaceCwd: '/workspace'
    })
  return { importer, lookup }
}

function adoptedRecord() {
  return {
    provider: 'codex',
    location: { wslDistro: null },
    currentFence: 1,
    ownerObservation: { claimStatus: 'released' },
    accountHome: { variable: 'CODEX_HOME', path: dirname(root) },
    providerHandleChain: [
      {
        origin: 'adopted',
        handle: codexProviderHandle(PARENT),
        linkId: 'adopted-codex',
        mintedAtFence: 1,
        observedAt: 1_800_000_000_000
      }
    ]
  } satisfies Parameters<typeof refreshImportedCodexHistory>[0]
}

function indexRollout(path: string) {
  const db = new DatabaseSync(join(dirname(root), 'state_5.sqlite'))
  try {
    db.exec('CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)')
    db.prepare('INSERT OR REPLACE INTO threads VALUES (?, ?)').run(PARENT, path)
  } finally {
    db.close()
  }
}

const unconfirmed = {
  refusal: {
    code: 'agent_session_identity_required',
    details: { reason: 'transcriptCurrentUnconfirmed' }
  }
}

it.skipIf(process.platform === 'win32')(
  'rejects an indexed symlink to a rollout outside the account roots',
  async () => {
    const archive = join(dirname(root), 'archived_sessions')
    const prefix = await writeCodexHistoryFixture(root, PARENT, ['prefix'])
    const continuation = await writeCodexHistoryFixture(
      archive,
      CHILD,
      ['current'],
      prefix.position,
      PARENT
    )
    const outside = join(dirname(root), basename(continuation.filePath))
    await writeFile(outside, await readFile(continuation.filePath))
    const link = join(root, basename(outside))
    await symlink(outside, link, 'file')
    indexRollout(link)
    const { importer, lookup } = adoptionLookup()
    await expect(lookup()).rejects.toMatchObject(unconfirmed)
    expect(await importer.admitTranscriptPath({ store: root, transcriptPath: link })).toBeNull()
  }
)

it.each(['active', 'archive', 'eligibility race', 'writer race'] as const)(
  'restores the indexed continuation under the same native ID (%s)',
  async (scenario) => {
    const { importer, lookup } = adoptionLookup()
    const prefix = await writeCodexHistoryFixture(root, PARENT, ['same'])
    expect(await lookup()).toBe(prefix.filePath)
    const old = await writeCodexHistoryFixture(root, PARENT, ['same', 'discarded'])
    const c = await chat({ now: 1_800_000_000_000 }, PARENT)
    const record = adoptedRecord()
    const options = { codexSessionsDirs: [root] }
    const result = await importLegacyTranscriptIntoJournal({
      journal: c.journal,
      fence: 1,
      agent: 'codex',
      sessionId: PARENT,
      options: { ...options, filePath: old.filePath }
    })
    expect(result.ok).toBe(true)
    await refreshImportedCodexHistory(record, c.journal)
    const active = await writeCodexHistoryFixture(
      scenario === 'archive' ? join(dirname(root), 'archived_sessions') : root,
      CHILD,
      ['same', 'current'],
      prefix.position,
      PARENT
    )
    await expect(lookup()).rejects.toMatchObject(unconfirmed)
    const unchanged = await readTestJournalItems(c.journal)
    await expect(refreshImportedCodexHistory(record, c.journal)).rejects.toMatchObject(unconfirmed)
    expect(await readTestJournalItems(c.journal)).toEqual(unchanged)

    if (scenario === 'archive') {
      const wrongId = `${active.filePath}.zst`
      const wrongHeader = JSON.stringify({ type: 'session_meta', payload: { id: MIDDLE } })
      await writeFile(wrongId, zstdCompressSync(Buffer.from(`${wrongHeader}\n`)))
      indexRollout(wrongId)
      await expect(lookup()).rejects.toMatchObject(unconfirmed)
    }
    indexRollout(active.filePath)
    const before = await Promise.all([readFile(old.filePath), readFile(active.filePath)])
    const selected = await lookup()
    expect(selected).toBe(await realpath(active.filePath))
    expect(await importer.admitTranscriptPath({ store: root, transcriptPath: selected! })).toBe(
      selected
    )
    const expected = ['same', 'same answer', 'same', 'same answer', 'current', 'current answer']
    const prepared = await prepareLegacyTranscriptImport({
      agent: 'codex',
      sessionId: PARENT,
      options: { ...options, filePath: selected! }
    })
    expect(prepared.ok && prepared.items.map(({ body }) => body)).toMatchObject(
      expected.map((text) => ({ blocks: [{ text }] }))
    )
    await c.reopen()
    const oldCursor = c.journal.cursor()
    await refreshImportedCodexHistory({ ...record, currentFence: 2 }, c.journal)
    expect(c.journal.cursor()).toEqual(oldCursor)
    if (scenario === 'eligibility race' || scenario === 'writer race') {
      const journal = c.journal
      const write = journal.write.bind(journal)
      const append = async () =>
        write({
          kind: 'item',
          identity: { provider: 'orca', clientMessageId: 'concurrent' },
          body: { kind: 'status', text: 'Concurrent journal entry' },
          options: { fence: 1, turnScope: { kind: 'thread' } }
        })
      if (scenario === 'eligibility race') {
        const historyOrigin = journal.reads.historyOrigin
        vi.spyOn(journal.reads, 'historyOrigin').mockImplementationOnce(async () => {
          const origin = await historyOrigin()
          await append()
          return origin
        })
      } else {
        vi.spyOn(journal, 'write').mockImplementationOnce(async (operation, prepare) => {
          await append()
          const commit = await write(operation, prepare)
          expect(commit.publication?.resetPrompts).toBeUndefined()
          return commit
        })
      }
      await refreshImportedCodexHistory(record, journal)
      expect(journal.cursor().epoch).toBe(oldCursor.epoch)
      expect((await readTestJournalItems(journal)).map(({ body }) => body)).toMatchObject([
        ...unchanged.map(({ body }) => body),
        { kind: 'status', text: 'Concurrent journal entry' }
      ])
      return
    }
    await refreshImportedCodexHistory(record, c.journal)
    const items = await readTestJournalItems(c.journal)
    expect(items.map(({ body }) => body)).toMatchObject(
      expected.map((text) => ({ blocks: [{ text }] }))
    )
    const cursor = c.journal.cursor()
    await refreshImportedCodexHistory(record, c.journal)
    expect(c.journal.cursor()).toEqual(cursor)
    expect(await Promise.all([readFile(old.filePath), readFile(active.filePath)])).toEqual(before)
  }
)

it('refreshes tool output and turn state without changing message or provider item identities', async () => {
  const prefix = await writeCodexHistoryFixture(root, PARENT, ['same'])
  const continuation = await writeCodexHistoryFixture(root, CHILD, [], prefix.position, PARENT)
  const put = async (output: string, error: { message: string } | null) => {
    const turnId = 'tool-only-turn'
    const payloads = [
      { type: 'task_started' },
      {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'tool-only-item',
          command: ['cat', 'example.txt'],
          cwd: '/workspace',
          status: 'completed',
          aggregated_output: output,
          exit_code: 0
        }
      },
      { type: 'task_complete', error }
    ]
    const events = payloads.map((payload, index) => ({
      type: 'event_msg',
      timestamp: new Date(Date.UTC(2026, 9, 27, 0, 1, index)).toISOString(),
      ordinal: continuation.position.end_ordinal_exclusive + index,
      payload: { ...payload, thread_id: PARENT, turn_id: turnId }
    }))
    const jsonl = [...continuation.records, ...events].map((record) => JSON.stringify(record))
    await writeFile(continuation.filePath, `${jsonl.join('\n')}\n`)
  }
  const journal = await chat({ now: 1_800_000_000_000 }, PARENT)
  const importHistory = () =>
    importLegacyTranscriptIntoJournal({
      journal: journal.journal,
      fence: 1,
      agent: 'codex',
      sessionId: PARENT,
      options: { filePath: continuation.filePath, codexSessionsDirs: [root] }
    })
  const items = () => readTestJournalItems(journal.journal)
  const tool = async () => (await items()).find(({ body }) => body.kind === 'tool-call')
  const turn = async () => (await items()).find(({ body }) => body.kind === 'turn')
  const record = adoptedRecord()
  indexRollout(continuation.filePath)

  await put('old tool output', null)
  expect((await importHistory()).ok).toBe(true)
  expect((await tool())?.body).toMatchObject({ output: { head: 'old tool output' } })
  expect((await turn())?.body).toMatchObject({ state: 'completed', outcome: 'success' })
  const initial = await items()

  await put('updated tool output', null)
  await journal.reopen()
  await refreshImportedCodexHistory(record, journal.journal)
  expect((await tool())?.body).toMatchObject({ output: { head: 'updated tool output' } })
  expect((await turn())?.body).toEqual(initial.find(({ body }) => body.kind === 'turn')?.body)

  await put('updated tool output', { message: 'fixture failure' })
  await journal.reopen()
  await refreshImportedCodexHistory(record, journal.journal)
  expect((await turn())?.body).toMatchObject({ state: 'completed', outcome: 'failure' })
  const updated = await items()
  expect(updated.map(({ itemId }) => itemId)).toEqual(initial.map(({ itemId }) => itemId))
  expect(updated.filter(({ body }) => body.kind === 'message').map(({ body }) => body)).toEqual(
    initial.filter(({ body }) => body.kind === 'message').map(({ body }) => body)
  )

  const cursor = journal.journal.cursor()
  await journal.reopen()
  await refreshImportedCodexHistory(record, journal.journal)
  expect(journal.journal.cursor()).toEqual(cursor)
})
