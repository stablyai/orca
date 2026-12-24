import {
  captureThreadAdmission,
  invalidateThreadDirectory
} from '../launch/thread-directory-generation'
import { recordedThreadRetirement } from './thread-retirement'
import { setEnvironmentData } from 'node:worker_threads'
import { AttachedWindowPublishers } from '../../session-graph/attached-window-publishers'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import { threadWindowMatches } from '../../rpc/methods/structured-sessions/creation/thread-window-matches'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import {
  holdAgentSessionPublicationFence,
  revokeAgentSessionPublicationFences
} from '../agent-session-publication-fence'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedTestAgentSessionRecordStore } from './agent-session-record-store-persistence.test-fixture'
import {
  openTestAgentSessionRecordStore,
  closeTestAgentSessionDatabase
} from './agent-session-record-store-test-harness'
import { isPersistedAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  encodeAgentSessionRecord,
  decodePersistedAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import {
  applyAgentSessionStoreCommand,
  agentSessionStoreCommandSelection
} from './agent-session-store-command'
import { AgentSessionTabTable } from './agent-session-tab-table'
import type { AgentSessionStoreState } from './agent-session-store-state'
import { hasIndependentDraftWriter } from '../../rpc/server/pairing/device-entry'

// 构造真实的两端记录和标签表，检查写入边界而非 RPC 调用次数。
function pair() {
  const origin = {
    kind: 'new-thread' as const,
    callerKey: 'desktop-renderer' as const,
    windowKey: 'window',
    windowGeneration: 'render-1',
    connectionId: 'owner',
    tabId: 'src',
    generation: 'before'
  }
  const source = agentSessionRecordFixture({ sessionId: 'source-id', threadOrigin: origin })
  const target = agentSessionRecordFixture({
    sessionId: 'target-id',
    location: { workspaceId: 'other' },
    threadOrigin: { ...origin, tabId: 'dst', generation: 'operation', pendingSource: 'source-id' },
    threadDirectory: { path: '/p', real: '/p', device: '1', inode: '2', birth: '3' }
  })
  const tabs = new AgentSessionTabTable()
  tabs.show('source-id', 'src')
  tabs.show('target-id', 'dst')
  const state: AgentSessionStoreState = {
    records: new Map([
      ['source-id', source],
      ['target-id', target]
    ]),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    sessionTabs: tabs
  }
  const guard = {
    directory: captureThreadAdmission(target)!,
    origin: { ...origin },
    windowGeneration: 'render-1',
    targetTabId: 'dst',
    expires: Number.MAX_SAFE_INTEGER,
    targetId: 'target-id',
    operation: 'operation',
    workspaceId: 'workspace-1',
    targetWorkspaceId: 'other'
  }
  const close = () =>
    applyAgentSessionStoreCommand(state, {
      kind: 'tab-visibility',
      sessionId: 'source-id',
      visible: false,
      legacyTabIds: [],
      onlyIfUnsent: guard
    })
  return { source, target, guard, tabs, state, close }
}
it('retires just the founding tab and transfers its origin only to the reserved target', () => {
  const { tabs, state, close } = pair()
  close()
  expect(tabs.entries()).toEqual([['dst', 'target-id']])
  expect(state.records.get('source-id')?.threadOrigin?.retiredTo).toBe('target-id')
  expect(state.records.get('target-id')?.threadOrigin?.pendingSource).toBeUndefined()
  const proof = (operation: string) =>
    recordedThreadRetirement(
      state.records.get('source-id'),
      state.records.get('target-id'),
      tabs.tabIdFor('source-id'),
      tabs.tabIdFor('target-id'),
      operation
    )
  expect(proof('operation')).toBe(true)
  expect(proof('other')).toBe(false)
  expect(close).toThrow()
  applyAgentSessionStoreCommand(state, {
    kind: 'tab-visibility',
    sessionId: 'source-id',
    visible: true,
    tabId: 'src',
    legacyTabIds: [],
    now: 100
  })
  expect(state.records.get('source-id')?.reopenedAt).toBe(100)
  expect(proof('operation')).toBe(false)
  expect(state.records.get('source-id')?.threadOrigin).toBeUndefined()
  expect(close).toThrow()
})
it('keeps both tabs when the writer observes another caller, reopen, origin or acquisition', () => {
  for (const change of [
    'window',
    'connection',
    'reopen',
    'ordinary',
    'fence',
    'generation',
    'target-id',
    'renderer'
  ]) {
    const { source, target, guard, tabs, close } = pair()
    if (change === 'window') {
      guard.origin.windowKey = 'wrong'
    }
    if (change === 'connection') {
      guard.origin.connectionId = 'wrong'
    }
    if (change === 'reopen') {
      source.reopenedAt = 12
    }
    if (change === 'ordinary') {
      delete source.threadOrigin
    }
    if (change === 'fence') {
      source.lease.runtimeFence = 2
    }
    if (change === 'generation') {
      guard.origin.generation = 'reused'
    }
    if (change === 'renderer') {
      guard.windowGeneration = 'new-window'
    }
    if (change === 'target-id') {
      target.lease.runtimeFence = 2
    }
    expect(close, change).toThrow()
    expect(tabs.entries()).toEqual([
      ['src', 'source-id'],
      ['dst', 'target-id']
    ])
  }
})
it('rejects missing presentation, failed activation and a change of window during confirmation', () => {
  const { target } = pair()
  let surface: { worktreeId: string; tabId: string } | null = null
  let active = false
  let owner = 'window'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this exercises only the host presentation, owner and activation reads.
  const runtime = {
    currentLocalStructuredSessionPresentation: () => surface,
    threadWindowGeneration: () => 'render-1',
    resolveWorkspaceIdentity: () => ({ workspaceKey: 'other' }),
    isActiveStructuredAgentSessionTab: () => active,
    windowOwnership: {
      groups: { ownerOfTab: () => owner },
      activeWorkspaceOf: () => ({ workspaceKey: 'other' })
    }
  } as unknown as Parameters<typeof threadWindowMatches>[0]
  const eligible = () => threadWindowMatches(runtime, target, true)
  expect(eligible()).toBe(false)
  surface = { worktreeId: 'other', tabId: 'dst' }
  expect(eligible()).toBe(false)
  active = true
  expect(eligible()).toBe(true)
  owner = 'other-window'
  expect(eligible()).toBe(false)
})
it('keeps the source when the target was closed', () => {
  const { tabs, state, close } = pair()
  tabs.hide('target-id')
  expect(close).toThrow()
  expect(tabs.tabIdFor('source-id')).toBe('src')
  expect(state.records.get('source-id')?.threadOrigin?.retiredTo).toBeUndefined()
})
it('treats a same-computer client with a separate IndexedDB as an independent writer', () => {
  expect(hasIndependentDraftWriter([{ pairingReach: 'this-computer', lastSeenAt: 1 }])).toBe(true)
  expect(hasIndependentDraftWriter([{ pairingReach: 'network', lastSeenAt: 0 }])).toBe(false)
})

it('preserves old and new rows but rejects malformed directory and origin fields', () => {
  const { target } = pair()
  for (const row of [agentSessionRecordFixture({ sessionId: 'legacy-id' }), target]) {
    const stored = encodeAgentSessionRecord(row)
    expect(isPersistedAgentSessionRecord(stored)).toBe(true)
    expect(encodeAgentSessionRecord(decodePersistedAgentSessionRecord(stored).record)).toEqual(
      stored
    )
  }
  const stored = encodeAgentSessionRecord(target)
  expect(
    isPersistedAgentSessionRecord({
      ...stored,
      threadDirectory: { ...target.threadDirectory, inode: 2 }
    })
  ).toBe(false)
  expect(
    isPersistedAgentSessionRecord({
      ...stored,
      threadOrigin: { ...target.threadOrigin, windowKey: '' }
    })
  ).toBe(false)
})
it('loads and invalidates the founding record on batch close even if the same tab reappears', () => {
  const { state, close, tabs } = pair()
  const command = { kind: 'tabs-hide' as const, sessionIds: ['source-id'], legacyTabIds: [] }
  expect(agentSessionStoreCommandSelection(command).recordIds).toEqual(['source-id'])
  applyAgentSessionStoreCommand(state, command)
  tabs.show('source-id', 'src')
  expect(close).toThrow()
})

it('rejects a queued SQL command revoked after validation and commits only while both owners remain', async () => {
  const root = await mkdtemp(join(tmpdir(), 'thread-fence-'))
  const { source, target, guard } = pair()
  try {
    await seedTestAgentSessionRecordStore(root, {
      records: [source, target],
      sessionTabs: [
        { sessionId: 'source-id', tabId: 'src' },
        { sessionId: 'target-id', tabId: 'dst' }
      ]
    })
    const lock = new Int32Array(new SharedArrayBuffer(4))
    setEnvironmentData('orca:writer-lock', lock)
    const store = await openTestAgentSessionRecordStore(root)
    setEnvironmentData('orca:writer-lock', undefined)
    const { db } = openJournalDomainDatabase(await initializeJournalDomainDatabase(root))
    try {
      const reports = new WorkspaceViewReports()
      const view = { other: { activeGroupId: 'group', editorFiles: {} } }
      reports.recordWindow(1, 'generation', view)
      for (const key of [
        'thread-layout:other',
        'thread-desktop',
        'thread-switch:source-id',
        'directory',
        'commit'
      ]) {
        const { fence, release } = holdAgentSessionPublicationFence([
          'thread-layout:other',
          'thread-desktop',
          'thread-switch:source-id'
        ])
        try {
          Atomics.store(lock, 0, 1)
          // 用另一条连接冻结写线程，直到主进程完成校验并将命令交给写队列。
          db.exec('BEGIN IMMEDIATE')
          const write = store.setSessionTabVisibility('source-id', false, undefined, {
            onlyIfUnsent: { ...guard, directory: captureThreadAdmission(target)! },
            writerFence: fence
          })
          try {
            await expect.poll(() => Atomics.load(lock, 0)).toBe(2)
            if (key === 'thread-layout:other') {
              reports.recordWindow(2, 'moved', view)
            } else if (key === 'directory') {
              invalidateThreadDirectory(target.location.workspaceId)
            } else {
              revokeAgentSessionPublicationFences([key])
            }
          } finally {
            db.exec('ROLLBACK')
          }
          if (key === 'commit') {
            await write
            expect(store.getSessionTabId('source-id')).toBeNull()
          } else {
            await expect(write).rejects.toThrow()
            expect(store.getSessionTabId('source-id')).toBe('src')
          }
          expect(store.getSessionTabId('target-id')).toBe('dst')
        } finally {
          release()
        }
      }
    } finally {
      db.close()
    }
    await closeTestAgentSessionDatabase(root)
    const reopened = await openTestAgentSessionRecordStore(root)
    expect(
      recordedThreadRetirement(
        reopened.getRecord('source-id'),
        reopened.getRecord('target-id'),
        reopened.getSessionTabId('source-id'),
        reopened.getSessionTabId('target-id'),
        guard.operation
      )
    ).toBe(true)
  } finally {
    setEnvironmentData('orca:writer-lock', undefined)
    await closeTestAgentSessionDatabase(root)
    await rm(root, { recursive: true, force: true })
  }
})

it('binds a cold Home by the requesting desktop and passes the same window through two retirements', () => {
  const publishers = new AttachedWindowPublishers()
  const gen = publishers.requestingWindowGeneration(7, 7, 'renderer', true)
  expect(gen).toBe('[7,"renderer"]')
  expect(publishers.threadWindowGeneration('home', 7, 'renderer', true)).toBeNull()
  publishers.views.recordWindow(7, 'renderer', { home: { activeGroupId: 'g', editorFiles: {} } })
  expect(publishers.threadWindowGeneration('home', 7, 'renderer', true)).toBe(gen)
  expect(publishers.threadWindowGeneration('home', 7, 'new-renderer', true)).toBeNull()
  const { state, close, guard, target, tabs } = pair()
  close()
  const middle = state.records.get('target-id')!
  const origin = middle.threadOrigin!
  state.records.set('third-id', {
    ...target,
    sessionId: 'third-id',
    location: { ...target.location, workspaceId: 'third' },
    threadOrigin: { ...origin, tabId: 'tab-c', generation: 'second', pendingSource: 'target-id' }
  })
  tabs.show('third-id', 'tab-c')
  applyAgentSessionStoreCommand(state, {
    kind: 'tab-visibility',
    sessionId: 'target-id',
    visible: false,
    legacyTabIds: [],
    onlyIfUnsent: {
      ...guard,
      directory: captureThreadAdmission(state.records.get('third-id'))!,
      origin,
      workspaceId: 'other',
      targetId: 'third-id',
      targetWorkspaceId: 'third',
      targetTabId: 'tab-c',
      operation: 'second'
    }
  })
  expect(tabs.entries()).toEqual([['tab-c', 'third-id']])
  expect(state.records.get('third-id')?.threadOrigin?.pendingSource).toBeUndefined()
})
