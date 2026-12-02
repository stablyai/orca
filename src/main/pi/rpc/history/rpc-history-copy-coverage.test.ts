import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createTrackedJournalOpener } from '../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { createDeferredStructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { readPiHistoryJournalView } from './rpc-history-journal-view'
import { catchUpPiSession } from './rpc-history-catch-up'

const journals = createTrackedJournalOpener({ legacyInputs: true })
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function openForkedPiJournal(options: {
  sessionId: string
  sessionFile: string
  originSessionFile?: string
  coveredIds: string[]
  includeParentRow?: { parentFile: string; recordId: string }
}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-pi-copy-coverage-'))
  const originFile = options.originSessionFile ?? options.sessionFile
  const journal = await journals.open({
    identity: {
      sessionId: options.sessionId,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'pi',
      providerHandle: {
        transport: 'jsonl-rpc',
        agent: 'pi',
        nativeId: options.sessionFile
      }
    } satisfies AgentSessionJournalIdentity,
    stateDirectory: root,
    now: () => 1_700_000_000
  })
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
  deferred.bind({ journal, fence: 1, publish: () => {} })
  cleanups.push(async () => {
    deferred.close()
    await journals.closeAll()
    await rm(root, { recursive: true, force: true })
  })

  await journal.write({
    kind: 'epoch-replace',
    reason: 'handle_forked',
    fence: 1,
    historyOrigin: {
      version: 1,
      kind: 'native_copy',
      providerHandle: { kind: 'opaque', agent: 'pi', value: originFile },
      unit: 'pi-entry',
      agent: 'pi',
      ids: options.coveredIds
    },
    items: options.includeParentRow
      ? [
          {
            identity: {
              provider: 'legacy',
              agent: 'pi',
              sessionId: options.includeParentRow.parentFile,
              recordId: options.includeParentRow.recordId
            },
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            ownerFence: 1,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
          }
        ]
      : []
  })
  return { journal, sink: deferred.sink }
}

describe('Pi history catch-up native copy coverage', () => {
  it('merges pi-entry historyOrigin IDs into accounted entries', async () => {
    const childFile = '/tmp/pi/2026-12-02T10-00-00-000Z_22222222-2222-4222-8222-222222222222.jsonl'
    const parentFile = '/tmp/pi/parent.jsonl'
    const { journal } = await openForkedPiJournal({
      sessionId: 'child-chat-merge',
      sessionFile: childFile,
      coveredIds: ['u1', 'a1', 'info1'],
      includeParentRow: { parentFile, recordId: 'u1' }
    })

    const view = await readPiHistoryJournalView(journal, new Set([childFile]), childFile)
    expect([...view.accounted].sort()).toEqual(['a1', 'info1', 'u1'])
  })

  it('ignores pi-entry coverage from a different session file', async () => {
    const childFile = '/tmp/pi/2026-12-02T10-00-00-000Z_22222222-2222-4222-8222-222222222222.jsonl'
    const otherFile = '/tmp/pi/2026-12-02T10-00-00-000Z_99999999-9999-4999-8999-999999999999.jsonl'
    const { journal } = await openForkedPiJournal({
      sessionId: 'child-chat-other',
      sessionFile: childFile,
      originSessionFile: otherFile,
      coveredIds: ['u1', 'a1']
    })

    const view = await readPiHistoryJournalView(journal, new Set([childFile]), childFile)
    expect([...view.accounted]).toEqual([])
  })

  it('skips re-importing inherited entries on first open of a forked Pi chat', async () => {
    const childFile = '/tmp/pi/2026-12-02T10-00-00-000Z_33333333-3333-4333-8333-333333333333.jsonl'
    const { journal, sink } = await openForkedPiJournal({
      sessionId: 'child-chat-skip',
      sessionFile: childFile,
      coveredIds: ['u1', 'a1']
    })
    const beforeCursor = journal.cursor()

    const result = await catchUpPiSession({
      connection: {
        request: async () => ({
          leafId: 'a1',
          entries: [
            { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'hi' } },
            {
              id: 'a1',
              parentId: 'u1',
              type: 'message',
              message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }] }
            }
          ]
        })
      },
      sessionId: 'child-chat-skip',
      sessionFile: childFile,
      lineage: new Set([childFile]),
      claim: null,
      sink,
      signal: new AbortController().signal,
      assertCurrent: () => {},
      logger: { warn: () => {}, error: () => {} }
    })

    expect(await readTestJournalItems(journal)).toEqual([])
    expect(result).toEqual({
      claim: { entry: 'a1', epoch: beforeCursor.epoch, sequence: beforeCursor.sequence },
      current: true
    })
  })
})
