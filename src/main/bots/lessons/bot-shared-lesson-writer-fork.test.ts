import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { applyJournalWriterStoreEffect } from '../../native-chat/agent-session-journal/writing/journal-writer-store-effect'
import {
  readPersistedTestAgentSessionStore,
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import type { AgentSessionReserveRequest } from '../../runtime/agent-session/ownership/agent-session-reservation-admission'
import type { AgentSessionStoreMutation } from '../../runtime/agent-session/records/agent-session-store-mutation'

let opSeq = 1

function makeForkRequest(
  sessionId: string,
  sourceSessionId: string,
  options: { portable?: boolean; adoptedNativeId?: string } = {}
): Omit<AgentSessionReserveRequest, 'spawnToken'> & { spawnToken: string } {
  const now = 1_700_000_002_000
  const operationId = `${now}-${String(opSeq++).padStart(32, '0')}`
  return {
    sessionId,
    location: {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: 'folder-bot-b',
      workspaceKind: 'folder' as const
    },
    provider: 'claude' as const,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/user/.claude' },
    forkedFrom: {
      sessionId: sourceSessionId,
      itemId: 'item-1',
      childBoundary: { kind: 'start' as const },
      ...(options.portable ? { portable: true as const } : {})
    },
    ...(options.adoptedNativeId
      ? {
          adoptedHandleLink: {
            linkId: `link-${sessionId}`,
            origin: 'adopted' as const,
            mintedAtFence: 1,
            observedAt: now,
            handle: claudeProviderHandle(options.adoptedNativeId, null)
          }
        }
      : {}),
    expectedFence: null,
    spawnToken: `spawn-${sessionId}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'pid-absent' as const },
    operation: {
      callerKey: 'caller-1',
      operationId,
      fingerprint: `fp-${sessionId}`
    },
    now
  }
}

describe('SQLite journal writer fork source selection for shared lessons', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('loads fork source records through the real SQLite journal writer for found, reserve, and fork-boundary mutations', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orca-lessons-writer-fork-'))
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }))

    const sourceWithLessonsId = 'writer-src-lessons'
    const sourceQuietId = 'writer-src-quiet'
    const boundaryChildId = 'writer-boundary-child'
    const boundaryQuietId = 'writer-boundary-quiet'

    const sourceWithLessons = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: sourceWithLessonsId })),
      botContextKeys: { soul: 'soul-1', memory: 'mem-1', sharedLessons: 'lessons-hash-1' }
    }
    const sourceQuiet = {
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: sourceQuietId })),
      botContextKeys: { soul: 'soul-2', memory: 'mem-2' }
    }
    const boundaryChild = agentSessionRecordFixture(
      agentSessionLeaseFixture({ sessionId: boundaryChildId })
    )
    const boundaryQuiet = agentSessionRecordFixture(
      agentSessionLeaseFixture({ sessionId: boundaryQuietId })
    )

    await seedTestAgentSessionRecordStore(tempDir, {
      records: [sourceWithLessons, sourceQuiet, boundaryChild, boundaryQuiet]
    })

    const nativeForkId = 'writer-native-fork'
    const portableForkId = 'writer-portable-fork'
    const reservedForkId = 'writer-reserved-fork'
    const quietNativeId = 'writer-quiet-native'
    const quietPortableId = 'writer-quiet-portable'

    await withTestAgentSessionDatabase(tempDir, (db) => {
      const run = (input: AgentSessionStoreMutation) =>
        applyJournalWriterStoreEffect(db, { kind: 'store', mutation: { input } })

      run({
        kind: 'command',
        command: {
          kind: 'found',
          request: makeForkRequest(nativeForkId, sourceWithLessonsId, {
            adoptedNativeId: 'writer-adopted-native-1'
          }),
          leaseTtlMs: 30_000,
          legacyTabIds: []
        }
      })
      run({
        kind: 'command',
        command: {
          kind: 'found',
          request: makeForkRequest(portableForkId, sourceWithLessonsId, { portable: true }),
          leaseTtlMs: 30_000,
          legacyTabIds: []
        }
      })
      run({
        kind: 'command',
        command: {
          kind: 'reserve',
          request: makeForkRequest(reservedForkId, sourceWithLessonsId, { portable: true }),
          leaseTtlMs: 30_000,
          legacyTabIds: []
        }
      })
      run({
        kind: 'fork-boundary',
        sessionId: boundaryChildId,
        forkedFrom: {
          sessionId: sourceWithLessonsId,
          itemId: 'item-1',
          childBoundary: { kind: 'start' }
        }
      })
      run({
        kind: 'command',
        command: {
          kind: 'found',
          request: makeForkRequest(quietNativeId, sourceQuietId, {
            adoptedNativeId: 'writer-adopted-quiet-1'
          }),
          leaseTtlMs: 30_000,
          legacyTabIds: []
        }
      })
      run({
        kind: 'command',
        command: {
          kind: 'found',
          request: makeForkRequest(quietPortableId, sourceQuietId, { portable: true }),
          leaseTtlMs: 30_000,
          legacyTabIds: []
        }
      })
      run({
        kind: 'fork-boundary',
        sessionId: boundaryQuietId,
        forkedFrom: {
          sessionId: sourceQuietId,
          itemId: 'item-1',
          childBoundary: { kind: 'start' }
        }
      })
    })

    const persisted = await readPersistedTestAgentSessionStore(tempDir)
    expect(persisted.records[nativeForkId]?.botContextKeys).toEqual({ sharedLessons: '?' })
    expect(persisted.records[portableForkId]?.botContextKeys).toEqual({ sharedLessons: '?' })
    expect(persisted.records[reservedForkId]?.botContextKeys).toEqual({ sharedLessons: '?' })
    expect(persisted.records[boundaryChildId]?.botContextKeys).toEqual({ sharedLessons: '?' })
    expect(persisted.records[quietNativeId]?.botContextKeys).toBeUndefined()
    expect(persisted.records[quietPortableId]?.botContextKeys).toBeUndefined()
    expect(persisted.records[boundaryQuietId]?.botContextKeys).toBeUndefined()
    expect(persisted.records[sourceWithLessonsId]?.botContextKeys).toEqual(
      sourceWithLessons.botContextKeys
    )
  })
})
