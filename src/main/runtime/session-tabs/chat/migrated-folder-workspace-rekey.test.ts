import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  seedTestAgentSessionStoreFromNewerBuild
} from '../../agent-session/records/agent-session-record-store-test-harness'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { collectMigratedFolderWorktreePairs } from './migrated-folder-workspace-rekey'

function makeMeta(over: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    instanceId: 'ws-1',
    hostId: 'local',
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
    ...over
  }
}

function makeFolder(id: string): FolderWorkspace {
  return {
    id,
    projectGroupId: 'group-1',
    name: 'Folder',
    folderPath: '/projects/acme',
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
}

describe('collectMigratedFolderWorktreePairs', () => {
  it('collects only retired local folder keys from worktreeMeta.priorWorktreeIds', () => {
    const store = partialRuntimeStore({
      getFolderWorkspaces: () => [makeFolder('still-active')],
      getAllWorktreeMeta: () => ({
        'repo-a::/projects/acme::workspace:ws-1': makeMeta({
          priorWorktreeIds: ['folder:ws-1', 'repo-a::/projects/old']
        }),
        'repo-a::/projects/acme::workspace:still-active': makeMeta({
          priorWorktreeIds: ['folder:still-active']
        }),
        'ssh:box|repo-a::/remote/acme::workspace:ws-remote': makeMeta({
          hostId: 'ssh:box',
          priorWorktreeIds: ['folder:ws-remote']
        })
      })
    })

    expect(collectMigratedFolderWorktreePairs(store)).toEqual([
      ['folder:ws-1', 'repo-a::/projects/acme::workspace:ws-1']
    ])
  })
})

describe('StructuredSessionWorkspaceScope startup recovery and writability guard', () => {
  let directory: string | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (directory) {
      await closeTestAgentSessionDatabase(directory)
      await rm(directory, { recursive: true, force: true })
      directory = undefined
    }
  })

  it('flushes pending profile writes before reconciling migrated folder pairs during startup restoration', async () => {
    const order: string[] = []
    const store = partialRuntimeStore({
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({
        'repo-anchor::/projects/acme::workspace:ws-1': makeMeta({
          priorWorktreeIds: ['folder:ws-1']
        })
      }),
      flushPendingOrThrowAsync: vi.fn(async () => {
        order.push('flush')
      })
    })
    const runtime = new OrcaRuntimeService(store)
    const rekeySpy = vi
      .spyOn(runtime, 'rekeyMigratedWorkspaceSessions')
      .mockImplementation(async () => {
        order.push('rekey')
      })

    await runtime.reconcileMigratedFolderWorkspaceSessions()

    expect(order).toEqual(['flush', 'rekey'])
    expect(rekeySpy).toHaveBeenCalledWith([
      ['folder:ws-1', 'repo-anchor::/projects/acme::workspace:ws-1']
    ])
  })

  it('rejects upgrade writability check when journal store is opened read-only from a newer build', async () => {
    directory = await mkdtemp(join(tmpdir(), 'orca-rekey-readonly-'))
    await seedTestAgentSessionStoreFromNewerBuild(directory)
    const journalDatabase = await openTestAgentSessionDatabase(directory)
    const readOnlyStore = AgentSessionRecordStore.open({
      journalDatabase,
      records: await journalDatabase.loadRecords(),
      hostId: 'local',
      legacySessionTabIds: [],
      deletedChats: [],
      teammateHomeBots: () => []
    })
    expect(readOnlyStore.readOnly).toBe(true)

    const runtime = new OrcaRuntimeService(partialRuntimeStore({}))
    vi.spyOn(runtime, 'openAgentSessionRecordStore').mockResolvedValue(readOnlyStore)

    await expect(runtime.assertAgentSessionStoreWritable()).rejects.toThrow('read-only')
  })
})
