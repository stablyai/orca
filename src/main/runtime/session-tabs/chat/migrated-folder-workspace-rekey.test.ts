import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  hasPersistedStructuredAgentSessionStore,
  retireAgentSessionRecordStore
} from '../../agent-session/records/agent-session-record-store-slot'
import {
  closeTestAgentSessionDatabase,
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore,
  openTestAgentSessionRecordStoreSlot,
  seedTestAgentSessionStoreFromNewerBuild
} from '../../agent-session/records/agent-session-record-store-test-harness'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  assertPersistedAgentSessionStoreWritable,
  collectMigratedFolderWorktreePairs
} from './migrated-folder-workspace-rekey'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'

const NOW = 1_800_000_000_000
const OLD_ID = 'folder:ws-1'
const NEW_ID = 'repo-anchor::/projects/acme::workspace:ws-1'
const FOLDER_LOC: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: OLD_ID,
  workspaceKind: 'folder'
}
const MIGRATED_LOC: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: NEW_ID,
  workspaceKind: 'git-worktree'
}

const tempDirs: string[] = []
afterEach(async () => {
  await retireAgentSessionRecordStore(async (opened) => {
    await opened?.journalDatabase.close()
  })
  await closeTestAgentSessionRecordStores()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await closeTestAgentSessionDatabase(dir)
    await rm(dir, { recursive: true, force: true })
  }
})

function makeUpgradedStore(onFlush?: () => void) {
  const anchorRepo = {
    id: 'repo-anchor',
    path: '/projects/acme',
    displayName: 'acme',
    badgeColor: '#000',
    addedAt: 1,
    kind: 'folder' as const
  }
  const worktreeMeta: Record<string, WorktreeMeta> = {
    [NEW_ID]: {
      instanceId: 'ws-1',
      hostId: 'local' as const,
      displayName: 'Workspace',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      priorWorktreeIds: [OLD_ID]
    }
  }
  return partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [anchorRepo],
    getRepoForHost: (repoId, hostId) =>
      repoId === anchorRepo.id && hostId === 'local' ? anchorRepo : undefined,
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [
      {
        id: 'ws-1',
        projectGroupId: 'grp-remote',
        name: 'Remote Twin',
        folderPath: '/remote/acme',
        connectionId: 'box',
        executionHostId: 'ssh:box',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    getAllWorktreeMeta: () => worktreeMeta,
    getWorktreeMetaForHost: (worktreeId, hostId) =>
      hostId === 'local' ? worktreeMeta[worktreeId] : undefined,
    flushPendingOrThrowAsync: async () => {
      onFlush?.()
    }
  })
}

describe('migrated folder workspace startup reconciliation', () => {
  it('heals orphaned local folder sessions from real SQLite and stays idle on clean startups', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-rekey-reconcile-'))
    tempDirs.push(dir)
    const seeded = await openTestAgentSessionRecordStore(dir)
    await seeded.reserveOwner({
      sessionId: 'session-agy',
      location: FOLDER_LOC,
      provider: 'antigravity',
      accountHome: { variable: 'GEMINI_HOME', path: '/home/dev/.gemini' },
      expectedFence: null,
      spawnToken: 'spawn-1',
      claimKeyId: 'key-1',
      handoffOperationId: null,
      probe: { outcome: 'indeterminate', reason: 'test' },
      operation: { callerKey: 'c1', operationId: `${NOW}-${'1'.repeat(32)}`, fingerprint: 'fp-1' },
      now: NOW
    })
    await closeTestAgentSessionDatabase(dir)

    let flushed = false
    const store = makeUpgradedStore(() => {
      flushed = true
    })
    // A remote folder twin with the same id must not hide the retired local folder pair.
    expect(collectMigratedFolderWorktreePairs(store)).toEqual([[OLD_ID, NEW_ID]])

    const runtime = new OrcaRuntimeService(store)
    // With no opened store in the process slot, reconciliation stays idle.
    await runtime.parts.chats.workspaceChatRecords.reconcileMigratedFolders()
    expect(flushed).toBe(false)

    // Reopen through the real process slot as on a cold startup after an interrupted upgrade.
    const { store: reopened } = await openTestAgentSessionRecordStoreSlot({
      stateDirectory: dir,
      hostId: 'local',
      logger: createStructuredAgentSessionLogger(),
      legacySessionTabIds: [],
      teammateHomeBots: () => []
    })
    expect(reopened.hasLoadedLocalFolderWorkspace(OLD_ID)).toBe(true)

    await runtime.parts.chats.workspaceChatRecords.reconcileMigratedFolders()
    expect(flushed).toBe(true)
    expect(reopened.listWorkspaceSessions(MIGRATED_LOC)).toEqual({
      sessionIds: ['session-agy'],
      hasUnreadable: false
    })
    expect(reopened.hasLoadedLocalFolderWorkspaces()).toBe(false)

    // Subsequent clean startups short-circuit before touching the profile store.
    flushed = false
    await runtime.parts.chats.workspaceChatRecords.reconcileMigratedFolders()
    expect(flushed).toBe(false)
  })

  it('blocks upgrade pre-check when the persisted SQLite store is from a newer build', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-rekey-ro-'))
    tempDirs.push(dir)
    const seeded = await openTestAgentSessionRecordStore(dir)
    await seeded.reserveOwner({
      sessionId: 'session-newer',
      location: FOLDER_LOC,
      provider: 'antigravity',
      accountHome: { variable: 'GEMINI_HOME', path: '/home/dev/.gemini' },
      expectedFence: null,
      spawnToken: 'spawn-newer',
      claimKeyId: 'key-newer',
      handoffOperationId: null,
      probe: { outcome: 'indeterminate', reason: 'test' },
      operation: { callerKey: 'c2', operationId: `${NOW}-${'2'.repeat(32)}`, fingerprint: 'fp-2' },
      now: NOW
    })
    await closeTestAgentSessionDatabase(dir)
    await seedTestAgentSessionStoreFromNewerBuild(dir)

    await expect(
      assertPersistedAgentSessionStoreWritable(
        () => hasPersistedStructuredAgentSessionStore(dir),
        async () =>
          (
            await openTestAgentSessionRecordStoreSlot({
              stateDirectory: dir,
              hostId: 'local',
              logger: createStructuredAgentSessionLogger(),
              legacySessionTabIds: [],
              teammateHomeBots: () => []
            })
          ).store
      )
    ).rejects.toThrow(/read-only|unreadable/)
  })
})
