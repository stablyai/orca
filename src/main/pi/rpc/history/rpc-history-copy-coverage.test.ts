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
  includeInheritedTurn?: { turnItemId: string; assistantItemId: string }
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
        nativeId: originFile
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

  const items = [
    ...(options.includeParentRow
      ? [
          {
            identity: {
              provider: 'legacy' as const,
              agent: 'pi' as const,
              sessionId: options.includeParentRow.parentFile,
              recordId: options.includeParentRow.recordId
            },
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            ownerFence: 1,
            body: {
              kind: 'message' as const,
              role: 'user' as const,
              blocks: [{ type: 'text' as const, text: 'hi' }]
            }
          }
        ]
      : []),
    ...(options.includeInheritedTurn
      ? [
          {
            identity: {
              provider: 'legacy' as const,
              agent: 'pi' as const,
              sessionId: 'parent-chat',
              recordId: options.includeInheritedTurn.turnItemId
            },
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            ownerFence: 0,
            body: {
              kind: 'turn' as const,
              turnId: 'run:parent:1',
              state: 'completed' as const,
              outcome: 'success' as const,
              providerTurnId: 'a1'
            }
          },
          {
            identity: {
              provider: 'legacy' as const,
              agent: 'pi' as const,
              sessionId: 'parent-chat',
              recordId: options.includeInheritedTurn.assistantItemId
            },
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            ownerFence: 0,
            body: {
              kind: 'message' as const,
              role: 'assistant' as const,
              blocks: [{ type: 'text' as const, text: 'yo' }]
            }
          }
        ]
      : [])
  ]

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
    items
  })
  return { journal, sink: deferred.sink }
}

describe('Pi history catch-up native copy coverage', () => {
  it('separates pi-entry copy coverage from ambiguous lineage journal rows', async () => {
    const childFile = '/tmp/pi/2026-12-02T10-00-00-000Z_22222222-2222-4222-8222-222222222222.jsonl'
    const parentFile = '/tmp/pi/parent.jsonl'
    const { journal } = await openForkedPiJournal({
      sessionId: 'child-chat-merge',
      sessionFile: childFile,
      coveredIds: ['u1', 'a1', 'info1'],
      includeParentRow: { parentFile, recordId: 'u1' }
    })

    const view = await readPiHistoryJournalView(journal, new Set([childFile]), childFile)
    expect([...view.copyCovered].sort()).toEqual(['a1', 'info1', 'u1'])
    expect([...view.accounted]).toEqual([])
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
    expect([...view.copyCovered]).toEqual([])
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

  it('imports an uncovered external suffix after copied entries without re-importing covered entries', async () => {
    const childFile = '/tmp/pi/2026-12-02T10-00-00-000Z_44444444-4444-4444-8444-444444444444.jsonl'
    const { journal, sink } = await openForkedPiJournal({
      sessionId: 'child-chat-suffix',
      sessionFile: childFile,
      coveredIds: ['u1', 'a1']
    })

    const result = await catchUpPiSession({
      connection: {
        request: async () => ({
          leafId: 'a2',
          entries: [
            { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'hi' } },
            {
              id: 'a1',
              parentId: 'u1',
              type: 'message',
              message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }] }
            },
            {
              id: 'u2',
              parentId: 'a1',
              type: 'message',
              message: { role: 'user', content: 'continued outside orca' }
            },
            {
              id: 'a2',
              parentId: 'u2',
              type: 'message',
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'external reply' }]
              }
            }
          ]
        })
      },
      sessionId: 'child-chat-suffix',
      sessionFile: childFile,
      lineage: new Set([childFile]),
      claim: null,
      sink,
      signal: new AbortController().signal,
      assertCurrent: () => {},
      logger: { warn: () => {}, error: () => {} }
    })

    const items = await readTestJournalItems(journal)
    expect(items.map((item) => item.itemId)).toEqual([
      `legacy:pi:${encodeURIComponent(childFile)}:u2`,
      `legacy:pi:${encodeURIComponent(childFile)}:a2`
    ])
    expect(result.current).toBe(true)
    expect(result.claim?.entry).toBe('a2')
  })

  it('imports an uncovered suffix even when inherited parent turn rows precede childBoundary', async () => {
    const childFile = '/tmp/pi/2026-12-02T10-00-00-000Z_55555555-5555-4555-8555-555555555555.jsonl'
    const { journal, sink } = await openForkedPiJournal({
      sessionId: 'child-chat-inherited-turn',
      sessionFile: childFile,
      coveredIds: ['u1', 'a1'],
      includeInheritedTurn: { turnItemId: 't1', assistantItemId: 'm1' }
    })

    const result = await catchUpPiSession({
      connection: {
        request: async () => ({
          leafId: 'a2',
          entries: [
            { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'hi' } },
            {
              id: 'a1',
              parentId: 'u1',
              type: 'message',
              message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }] }
            },
            {
              id: 'u2',
              parentId: 'a1',
              type: 'message',
              message: { role: 'user', content: 'external follow-up' }
            },
            {
              id: 'a2',
              parentId: 'u2',
              type: 'message',
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'external answer' }]
              }
            }
          ]
        })
      },
      sessionId: 'child-chat-inherited-turn',
      sessionFile: childFile,
      lineage: new Set([childFile]),
      inheritedBoundary: { kind: 'item', itemId: 'legacy:pi:parent-chat:m1' },
      claim: null,
      sink,
      signal: new AbortController().signal,
      assertCurrent: () => {},
      logger: { warn: () => {}, error: () => {} }
    })

    const items = await readTestJournalItems(journal)
    const importedIds = items
      .filter((item) => item.itemId.startsWith(`legacy:pi:${encodeURIComponent(childFile)}:`))
      .map((item) => item.itemId)
    expect(importedIds).toContain(`legacy:pi:${encodeURIComponent(childFile)}:u2`)
    expect(importedIds).toContain(`legacy:pi:${encodeURIComponent(childFile)}:a2`)
    expect(importedIds).not.toContain(`legacy:pi:${encodeURIComponent(childFile)}:u1`)
    expect(importedIds).not.toContain(`legacy:pi:${encodeURIComponent(childFile)}:a1`)
    expect(result.current).toBe(true)
    expect(result.claim?.entry).toBe('a2')
  })

  it('matches native copy coverage across a directory-fork lineage after worktree relocation', async () => {
    const copiedFile =
      '/tmp/pi/old/2026-12-02T10-00-00-000Z_66666666-6666-4666-8666-666666666666.jsonl'
    const relocatedFile =
      '/tmp/pi/new/2026-12-02T10-05-00-000Z_77777777-7777-4777-8777-777777777777.jsonl'
    const { journal, sink } = await openForkedPiJournal({
      sessionId: 'child-chat-relocated',
      sessionFile: relocatedFile,
      originSessionFile: copiedFile,
      coveredIds: ['u1', 'a1']
    })

    const result = await catchUpPiSession({
      connection: {
        request: async () => ({
          leafId: 'a2',
          entries: [
            { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'hi' } },
            {
              id: 'a1',
              parentId: 'u1',
              type: 'message',
              message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }] }
            },
            {
              id: 'u2',
              parentId: 'a1',
              type: 'message',
              message: { role: 'user', content: 'after move' }
            },
            {
              id: 'a2',
              parentId: 'u2',
              type: 'message',
              message: { role: 'assistant', content: [{ type: 'text', text: 'replied' }] }
            }
          ]
        })
      },
      sessionId: 'child-chat-relocated',
      sessionFile: relocatedFile,
      lineage: new Set([copiedFile, relocatedFile]),
      claim: null,
      sink,
      signal: new AbortController().signal,
      assertCurrent: () => {},
      logger: { warn: () => {}, error: () => {} }
    })

    const items = await readTestJournalItems(journal)
    expect(items.map((item) => item.itemId)).toEqual([
      `legacy:pi:${encodeURIComponent(relocatedFile)}:u2`,
      `legacy:pi:${encodeURIComponent(relocatedFile)}:a2`
    ])
    expect(result.current).toBe(true)
    expect(result.claim?.entry).toBe('a2')
  })
})
