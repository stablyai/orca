import { mkdtemp, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { settledWriteStub } from '../../../providers/testing/settled-pty-write-stub'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  hostSleepKey,
  WorktreeTerminalSleepStates
} from '../../terminal/stop/worktree-terminal-sleep-key'
import {
  getRuntimeFolderWorkspaceInstanceId,
  getRuntimeFolderWorkspaceRootId
} from '../catalog/runtime-folder-workspace'

async function withFolderRemoval(
  run: (fixture: ReturnType<typeof folderRemovalFixture>) => Promise<void>
): Promise<void> {
  const path = await mkdtemp(join(tmpdir(), 'orca-sleep-removal-'))
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    await run(folderRemovalFixture(path))
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
    await rmdir(path)
  }
}

function folderRemovalFixture(path: string) {
  const local: Repo = {
    id: 'repo',
    path,
    displayName: 'Folder',
    badgeColor: '',
    addedAt: 0,
    kind: 'folder'
  }
  const remote: Repo = { ...local, connectionId: 'other-host' }
  const repos = [local]
  const rows: Record<string, WorktreeMeta> = {}
  const byHost = new Map<string, WorktreeMeta>()
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => repos,
      getRepo: () => repos[0],
      getAllWorktreeMeta: () => rows,
      getWorktreeMeta: (id) => rows[id],
      getWorktreeMetaForHost: (id, hostId) => byHost.get(hostSleepKey(hostId, id)),
      getAllWorktreeMetaForHost: (hostId) =>
        Object.fromEntries(
          Object.keys(rows).flatMap((id) => {
            const row = byHost.get(hostSleepKey(hostId, id))
            return row ? [[id, row]] : []
          })
        ),
      removeWorktreeMeta: ({ id, hostId }) => {
        byHost.delete(hostSleepKey(hostId, id))
        const sibling = byHost.get(hostSleepKey('ssh:other-host', id))
        if (sibling) {
          rows[id] = sibling
        } else {
          delete rows[id]
        }
      }
    })
  )
  const write = () => true
  runtime.setPtyController({
    write,
    writeWithSettlement: settledWriteStub(write),
    kill: () => false,
    listProcesses: async () => []
  })
  const acquireWatcher = vi
    .spyOn(runtime, 'acquireFileWatcherRemoval')
    .mockResolvedValue({ finish: async () => {} })

  function add(repo: Repo, instanceId?: string): string {
    const id = instanceId
      ? getRuntimeFolderWorkspaceInstanceId(repo, instanceId)
      : getRuntimeFolderWorkspaceRootId(repo)
    const hostId = getRepoExecutionHostId(repo)
    const row: WorktreeMeta = {
      instanceId: instanceId ?? 'root',
      hostId,
      displayName: instanceId ?? 'root',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    }
    rows[id] = row
    byHost.set(hostSleepKey(hostId, id), row)
    runtime.invalidateResolvedWorktreeCache()
    return id
  }

  async function sleep(id: string): Promise<void> {
    await runtime.sleepTerminalsForWorktree(`id:${id}`)
  }

  function remove(id: string, hostId?: ExecutionHostId) {
    return runtime.removeManagedWorktree(`id:${id}`, { hostId })
  }

  const set = vi.spyOn(WorktreeTerminalSleepStates.prototype, 'set')
  function observeSleepRecords(): WorktreeTerminalSleepStates<unknown> {
    const records = set.mock.contexts[0]
    set.mockRestore()
    if (!(records instanceof WorktreeTerminalSleepStates)) {
      throw new Error('Workspace sleep did not publish a record')
    }
    return records
  }

  return { local, remote, repos, byHost, add, sleep, remove, acquireWatcher, observeSleepRecords }
}

// #54973: sequential folder removals must release both indexes with only one instance at a time.
it.each([150, 1_500])(
  'retains no sleep records after %i folder workspace removals',
  async (count) => {
    await withFolderRemoval(async ({ local, byHost, add, sleep, remove, observeSleepRecords }) => {
      add(local)
      const ids: string[] = []
      let records: WorktreeTerminalSleepStates<unknown> | undefined
      for (let index = 0; index < count; index++) {
        const id = add(local, `11111111-1111-4111-a111-${String(index).padStart(12, '0')}`)
        ids.push(id)
        await sleep(id)
        records ??= observeSleepRecords()
        await remove(id)
      }
      expect(byHost.size).toBe(1)
      expect({
        primary: records?.size,
        secondary: ids.filter((id) => records?.hasWorkspace(id)).length
      }).toEqual({ primary: 0, secondary: 0 })
    })
  }
)

it('cleans only the removed host after a successful folder workspace removal', async () => {
  await withFolderRemoval(async (fixture) => {
    const { local, remote, repos, add, sleep, remove, acquireWatcher, observeSleepRecords } =
      fixture
    const root = add(local)
    await sleep(root)
    const records = observeSleepRecords()
    const rootKey = hostSleepKey('local', root)
    const rootSleep = records.get(rootKey)
    await expect(remove(root, 'local')).rejects.toThrow('Cannot delete the project root workspace')
    expect(records.get(rootKey)).toBe(rootSleep)

    const instance = '11111111-1111-4111-a111-111111111111'
    const id = add(local, instance)
    await sleep(id)
    const localKey = hostSleepKey('local', id)
    const localSleep = records.get(localKey)
    acquireWatcher.mockRejectedValueOnce(new Error('watcher teardown unavailable'))
    await expect(remove(id, 'local')).rejects.toThrow('watcher teardown unavailable')
    expect(records.get(localKey)).toBe(localSleep)

    repos.splice(0, 1, remote)
    add(remote)
    add(remote, instance)
    const remoteHost = getRepoExecutionHostId(remote)
    await sleep(id)
    const remoteKey = hostSleepKey(remoteHost, id)
    const remoteSleep = records.get(remoteKey)
    expect(remoteSleep).toBeDefined()
    repos.unshift(local)
    add(local, instance)
    await expect(remove(id)).rejects.toThrow(/ambiguous/)
    expect(records.get(localKey)).toBe(localSleep)
    expect(records.get(remoteKey)).toBe(remoteSleep)

    await remove(id, 'local')
    expect(records.has(localKey)).toBe(false)
    expect(records.get(remoteKey)).toBe(remoteSleep)
    expect(records.hasWorkspace(id)).toBe(true)
    await remove(id, remoteHost)
    expect(records.has(remoteKey)).toBe(false)
    expect(records.hasWorkspace(id)).toBe(false)
    expect(records.get(rootKey)).toBe(rootSleep)
  })
})
