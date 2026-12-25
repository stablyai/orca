import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  HostQualifiedKnownWorktreeResult,
  SshExecutionHostId
} from '../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { IpcHandleListener } from '../../lazy-ipc-handle-group'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { registerHostCatalogHandlers } from './register-host-catalog-handlers'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

const REPO_COUNT = 150
const WORKTREES_PER_REPO = 20

function metaOn(hostId: SshExecutionHostId): WorktreeMeta {
  return mergeWorktreeMetaForWrite(undefined, { hostId })
}

function sshRepo(id: string, connectionId: string): Repo {
  return {
    id,
    path: `/srv/${id}`,
    displayName: id,
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git',
    connectionId
  }
}

function setup(repos: Repo[], meta: Record<string, WorktreeMeta>) {
  const hostReads: (ExecutionHostId | undefined)[] = []
  const store = partialRuntimeStore({
    getRepos: () => repos,
    getRepo: (id) => repos.find((repo) => repo.id === id),
    getProjectHostSetups: () => [],
    setWorktreeMeta: () => metaOn('ssh:box'),
    getAllWorktreeMeta: () => meta,
    getAllWorktreeMetaForHost: (hostId, repoId) => {
      hostReads.push(repoId === undefined ? hostId : undefined)
      const out: Record<string, WorktreeMeta> = {}
      for (const id in meta) {
        if (!meta[id].hostId || meta[id].hostId === hostId) {
          out[id] = meta[id]
        }
      }
      return out
    }
  })
  const handlers = new Map<string, IpcHandleListener>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host catalog handlers read only the stubbed store members.
  const context = { store } as unknown as WorktreeIpcContext
  registerHostCatalogHandlers(context, {
    handle: (channel, listener) => handlers.set(channel, listener)
  })
  const call = <T>(channel: string, args: unknown): T => {
    const handler = handlers.get(channel)
    if (!handler) {
      throw new Error(`no handler for ${channel}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers ignore the event and return T for their channel.
    return handler({} as IpcMainInvokeEvent, args) as T
  }
  return { call, hostReads }
}

const paths = (result: HostQualifiedKnownWorktreeResult): string[] =>
  result.status === 'complete' ? result.result.worktrees.map((w) => w.path).sort() : ['rejected']

describe('batched known SSH worktree listing', () => {
  it('reads host metadata once for many repos and matches per-repo results', () => {
    const repos: Repo[] = []
    const meta: Record<string, WorktreeMeta> = {}
    for (let r = 0; r < REPO_COUNT; r += 1) {
      const repo = sshRepo(`repo-${r}`, 'box')
      repos.push(repo)
      for (let w = 0; w < WORKTREES_PER_REPO; w += 1) {
        meta[composeWorktreeId(repo.id, `/srv/${repo.id}-wt-${w}`)] = metaOn('ssh:box')
      }
    }
    const { call, hostReads } = setup(repos, meta)
    const box: SshExecutionHostId = 'ssh:box'
    const requests = repos.map((repo) => ({
      repoId: repo.id,
      executionHostId: box
    }))

    const batch: HostQualifiedKnownWorktreeResult[] = []
    for (let offset = 0; offset < requests.length; offset += 64) {
      batch.push(
        ...call<HostQualifiedKnownWorktreeResult[]>('worktrees:listKnownForExecutionHosts', {
          requests: requests.slice(offset, offset + 64)
        })
      )
    }

    expect(hostReads).toEqual(['ssh:box', 'ssh:box', 'ssh:box'])
    expect(batch).toHaveLength(REPO_COUNT)
    for (const [index, result] of batch.entries()) {
      expect(paths(result)).toHaveLength(WORKTREES_PER_REPO)
      expect(paths(result)).toEqual(
        paths(
          call<HostQualifiedKnownWorktreeResult>(
            'worktrees:listKnownForExecutionHost',
            requests[index]
          )
        )
      )
    }
  })

  it('rejects requests over the per-invocation budget without reading metadata', () => {
    const repos = Array.from({ length: 65 }, (_, index) => sshRepo(`repo-${index}`, 'box'))
    const { call, hostReads } = setup(repos, {})
    const results = call<HostQualifiedKnownWorktreeResult[]>(
      'worktrees:listKnownForExecutionHosts',
      {
        requests: repos.map((repo) => ({ repoId: repo.id, executionHostId: 'ssh:box' }))
      }
    )

    expect(results).toHaveLength(65)
    expect(results[64]).toEqual({
      status: 'rejected',
      repoId: 'repo-64',
      executionHostId: 'ssh:box'
    })
    expect(hostReads).toEqual(['ssh:box'])
  })

  it('keeps duplicate repo ids on different hosts isolated and rejects the rest', () => {
    const repos = [sshRepo('same', 'a'), sshRepo('same', 'b')]
    const meta: Record<string, WorktreeMeta> = {
      [composeWorktreeId('same', '/srv/on-a')]: metaOn('ssh:a'),
      [composeWorktreeId('same', '/srv/on-b')]: metaOn('ssh:b')
    }
    const { call } = setup(repos, meta)

    const results = call<HostQualifiedKnownWorktreeResult[]>(
      'worktrees:listKnownForExecutionHosts',
      {
        requests: [
          { repoId: 'same', executionHostId: 'ssh:a' },
          { repoId: 'same', executionHostId: 'ssh:b' },
          { repoId: 'same', executionHostId: 'ssh:c' },
          { repoId: 'same', executionHostId: 'local' }
        ]
      }
    )

    expect(paths(results[0])).toEqual(['/srv/on-a'])
    expect(paths(results[1])).toEqual(['/srv/on-b'])
    expect(results[2].status).toBe('rejected')
    expect(results[3].status).toBe('rejected')
  })

  it('rejects only the request whose owner lookup throws and still lists healthy repos', () => {
    const bad = sshRepo('bad', 'box')
    Object.defineProperty(bad, 'connectionId', {
      get: () => {
        throw new Error('ambiguous persisted alias')
      }
    })
    const repos = [bad, sshRepo('good', 'box')]
    const meta: Record<string, WorktreeMeta> = {
      [composeWorktreeId('good', '/srv/good-wt')]: metaOn('ssh:box')
    }
    const { call } = setup(repos, meta)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const results = call<HostQualifiedKnownWorktreeResult[]>(
      'worktrees:listKnownForExecutionHosts',
      {
        requests: [
          { repoId: 'bad', executionHostId: 'ssh:box' },
          { repoId: 'good', executionHostId: 'ssh:box' }
        ]
      }
    )

    expect(results[0]).toEqual({ status: 'rejected', repoId: 'bad', executionHostId: 'ssh:box' })
    expect(paths(results[1])).toEqual(['/srv/good-wt'])
  })
})
