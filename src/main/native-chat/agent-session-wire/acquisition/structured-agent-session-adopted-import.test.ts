// @orca-isolated-worker -- This test owns the temporary Claude import worker bundle.
import { build } from 'esbuild'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import * as workerEntries from '../../../worker-threads/worker-thread-entry-path'
import { readTestJournalItems } from '../../agent-session-journal/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { importAdoptedTranscript } from './structured-agent-session-adopted-import'

it('persists the selected Claude branch only after its logical parent is available', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-adoption-'))
  const journals = createTrackedJournalOpener()
  const providerSessionId = '7ba439ec-129a-43ed-8adf-4e62ce127586'
  const filePath = join(root, `${providerSessionId}.jsonl`)
  const record = agentSessionRecordFixture({ sessionId: HOST_TEST_SESSION })
  const providerHandle = claudeProviderHandle(providerSessionId, null)
  const params = hostTestAttachParams(null, {
    agent: 'claude',
    provider: 'claude',
    providerHandle: undefined,
    accountHome: record.accountHome,
    location: record.location,
    adopt: {
      providerHandle,
      transcriptPath: filePath,
      source: { providerSessionId, workspaceCwd: root }
    }
  })
  const openJournal = () =>
    journals.open({
      stateDirectory: root,
      identity: {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: 'claude',
        providerHandle
      }
    })
  const user = (uuid: string, parentUuid: string | null) => ({
    type: 'user',
    uuid,
    parentUuid,
    message: { role: 'user', content: uuid }
  })
  const boundary = {
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'boundary',
    parentUuid: null,
    logicalParentUuid: 'saved branch'
  }
  const save = (rows: object[]) =>
    writeFile(
      filePath,
      rows
        .map((row) => JSON.stringify({ sessionId: providerSessionId, cwd: root, ...row }))
        .join('\n')
    )
  const entryPath = workerEntries.resolveWorkerThreadEntryPath
  try {
    await build({
      entryPoints: [
        resolve(
          'src/main/native-chat/agent-session-journal/history-import/journal-claude-import-worker-entry.ts'
        )
      ],
      outdir: root,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent'
    })
    vi.spyOn(workerEntries, 'resolveWorkerThreadEntryPath').mockImplementation((layout, entry) =>
      entry === 'journal-claude-import-worker-entry.js'
        ? join(root, entry)
        : entryPath(layout, entry)
    )
    const journal = await openJournal()
    const attached = { journal, unconfirmedClientMessageIds: [] }
    const initial = journal.cursor()
    const after = user('after compaction', boundary.uuid)
    await save([user('first', null), boundary, after])
    await expect(importAdoptedTranscript(params, attached, record, null)).rejects.toThrow(
      'incomplete compaction history'
    )
    expect(journal.cursor()).toEqual(initial)

    await save([
      user('first', null),
      user('discarded branch', 'first'),
      user('saved branch', 'first'),
      boundary,
      after
    ])
    await importAdoptedTranscript(params, attached, record, null)
    const cursor = journal.cursor()
    expect(cursor.sequence).toBeGreaterThan(1)
    await journals.closeAll()
    const reopened = await openJournal()
    await save([user('first', null), boundary, after])
    await importAdoptedTranscript(params, { ...attached, journal: reopened }, record, null)
    expect(reopened.cursor()).toEqual(cursor)
    const rows = await readTestJournalItems(reopened)
    expect(rows.map((row) => row.body)).toMatchObject([
      { kind: 'message', blocks: [{ text: 'first' }] },
      { kind: 'message', blocks: [{ text: 'saved branch' }] },
      { kind: 'message', blocks: [{ text: 'after compaction' }] }
    ])
  } finally {
    vi.restoreAllMocks()
    await journals.closeAll()
    await rm(root, { recursive: true, force: true })
  }
})
