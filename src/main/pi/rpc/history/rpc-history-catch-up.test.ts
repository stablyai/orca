import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createTrackedJournalOpener } from '../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createAtRestHistorySink } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { catchUpPiSession } from './rpc-history-catch-up'
import { piHistoryAnchor, readPiHistoryJournalView } from './rpc-history-journal-view'
import { readPiSessionBranch } from './rpc-session-file-tail'
import { completedPiHistory, piHistoryEntryIdentity } from './rpc-history-import'

it('imports terminal turns after adoption and leaves unfinished prompts pending on disk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-pi-history-'))
  const journals = createTrackedJournalOpener({ legacyInputs: true })
  const sessionFile = join(root, 'pi.jsonl')
  const sessionId = 'pi-adopted'
  const lineage = new Set([sessionFile])
  try {
    const journal = await journals.open({
      stateDirectory: root,
      identity: {
        sessionId,
        workspaceId: 'workspace',
        hostId: 'local',
        agent: 'pi',
        providerHandle: { agent: 'pi', transport: 'jsonl-rpc', nativeId: sessionFile }
      },
      now: () => 1_800_000_000_000
    })
    await journal.appendItem(
      piHistoryEntryIdentity(sessionFile, 'a0'),
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Imported' }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const entries = [
      { id: 'u1', parentId: 'a0', type: 'message', message: { role: 'user', content: 'external' } },
      {
        id: 'a1',
        parentId: 'u1',
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'reply' }],
          stopReason: 'stop'
        }
      },
      {
        id: 'u2',
        parentId: 'a1',
        type: 'message',
        message: { role: 'user', content: 'unfinished' }
      }
    ]
    const transcript = [{ ...entries[1], id: 'a0', parentId: null }, ...entries]
    await writeFile(sessionFile, transcript.map((entry) => `${JSON.stringify(entry)}\n`).join(''))
    const branch = await readPiSessionBranch(
      sessionFile,
      'a0',
      new AbortController().signal,
      async () => {}
    )
    expect(completedPiHistory(branch?.path ?? []).map((entry) => entry.id)).toEqual(['u1', 'a1'])

    const previousClaim = { entry: 'a0', ...journal.cursor() }
    const result = await catchUpPiSession({
      connection: {
        request: async () => ({
          entries: [...entries, { ...entries[1], id: 'a2', parentId: 'u2' }],
          leafId: 'a2'
        })
      },
      sessionId,
      sessionFile,
      lineage,
      claim: null,
      sink: createAtRestHistorySink({ journal, record: { currentFence: 1 } }),
      signal: new AbortController().signal,
      assertCurrent: () => {},
      logger: recordingStructuredAgentSessionLogger().logger
    })
    const { accounted, ownWorkSequence } = await journal.reads.piHistory(lineage)
    expect([...accounted].filter((id) => /^[au]\d+$/.test(id))).toEqual([
      'a0',
      'u1',
      'a1',
      'u2',
      'a2'
    ])
    expect(ownWorkSequence).toBe(0)
    expect(result.current).toBe(true)
    expect(result.claim?.entry).toBe('a2')
    expect(piHistoryAnchor(previousClaim, await readPiHistoryJournalView(journal, lineage))).toBe(
      'a2'
    )
  } finally {
    await journals.closeAll()
    await rm(root, { recursive: true, force: true })
  }
})
