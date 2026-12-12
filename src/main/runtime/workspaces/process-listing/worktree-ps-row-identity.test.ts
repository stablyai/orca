import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { CheckStatus } from '../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { projectResolvedWorktreeLineage } from '../../../../shared/worktree/lineage/resolved-worktree-lineage'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import { attachRuntimeWorktreeAgentRows } from './runtime-worktree-agent-rows'
import { applyRuntimeWorktreePsSessionActivity } from './runtime-worktree-ps-activity'
import { buildRuntimeWorktreePsSummaries } from './runtime-worktree-ps-summaries'
import { runtimeWorktreePsRowKey } from './runtime-worktree-summary-paths'
import { WorktreePsBaseRowMemo } from './worktree-ps-base-row-memo'
import { readWorktreePsRowToken, stampImmutableWorktreePsRow } from './worktree-ps-row-identity'

const emptyLinks = {
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedGitLabMR: null,
  linkedGitLabIssue: null
}

function makeResolvedWorktree(overrides: Partial<ResolvedWorktree> = {}): ResolvedWorktree {
  const path = overrides.path ?? '/srv/wt-1'
  return {
    id: `repo-1::${path}`,
    repoId: 'repo-1',
    hostId: 'local',
    path,
    head: 'abc123',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: 'wt-1',
    comment: '',
    ...emptyLinks,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1000,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: { path, head: 'abc123', branch: 'refs/heads/feat', isBare: false, isMainWorktree: false },
    ...overrides
  }
}

function makeFolderWorkspace(overrides: Partial<FolderWorkspace> = {}): FolderWorkspace {
  return {
    id: 'fw-1',
    projectGroupId: 'grp-1',
    name: 'Scratch',
    folderPath: '/srv/scratch',
    comment: '',
    linkedTask: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1000,
    createdAt: 500,
    updatedAt: 500,
    ...overrides
  }
}

describe('worktree.ps row identity memo and invalidation invariants', () => {
  it('hides the row token from spread, Object.keys, JSON.stringify, and structuredClone', () => {
    const row = stampImmutableWorktreePsRow({ worktreeId: 'r::/a', branch: 'main' })
    expect(readWorktreePsRowToken(row)).toBeTypeOf('number')
    expect(Object.keys(row)).toEqual(['worktreeId', 'branch'])
    expect(JSON.parse(JSON.stringify(row))).toEqual({ worktreeId: 'r::/a', branch: 'main' })
    expect(readWorktreePsRowToken({ ...row })).toBeUndefined()
    expect(readWorktreePsRowToken(structuredClone(row))).toBeUndefined()
  })

  it('reuses worktree identity in both projectResolvedWorktreeLineage branches when lineage is empty', () => {
    const a = makeResolvedWorktree({ id: 'repo-1::/a', instanceId: 'i-a' })
    const b = makeResolvedWorktree({ id: 'repo-1::/b', instanceId: 'i-b' })
    const c = makeResolvedWorktree({ id: 'repo-1::/c', instanceId: 'i-c' })
    expect(projectResolvedWorktreeLineage([a, b], {})).toEqual([a, b])
    expect(projectResolvedWorktreeLineage([a, b], {})[0]).toBe(a)

    const withLineage = projectResolvedWorktreeLineage([a, b, c], {
      [b.id]: {
        worktreeId: b.id,
        parentWorktreeId: a.id,
        worktreeInstanceId: 'i-b',
        parentWorktreeInstanceId: 'i-a',
        origin: 'manual',
        capture: { source: 'manual-action', confidence: 'explicit' },
        createdAt: 1
      }
    })
    expect(withLineage[0]).not.toBe(a)
    expect(withLineage[1]).not.toBe(b)
    expect(withLineage[2]).toBe(c)
  })

  it('invalidates cached git and folder base rows on Stage-A mutations and evicts removed rows', () => {
    const memo = new WorktreePsBaseRowMemo()
    const repo: Repo = {
      id: 'repo-1',
      path: '/srv/repo-1',
      displayName: 'Repo One',
      badgeColor: '#000',
      addedAt: 1
    }
    let meta: WorktreeMeta = {
      displayName: 'wt-1',
      comment: '',
      ...emptyLinks,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1000,
      instanceId: 'inst-1',
      hostId: 'local'
    }
    const prData: {
      number: number
      state: 'open'
      title: string
      url: string
      checksStatus: CheckStatus
    } = { number: 42, state: 'open', title: 'PR', url: 'https://x/42', checksStatus: 'pending' }
    const folder = makeFolderWorkspace()
    const projectGroup = { id: 'grp-1', name: 'Group One', createdAt: 1, order: 0 }
    let worktrees = [makeResolvedWorktree({ instanceId: 'inst-1' })]
    const localWorktreeId = worktrees[0]!.id
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: buildRuntimeWorktreePsSummaries reads only these store getters.
    const store = {
      getRepos: () => [repo],
      getAllWorktreeMeta: () => ({ [localWorktreeId]: meta }),
      getWorktreeMeta: (id: string) => (id === localWorktreeId ? meta : undefined),
      peekWorktreeMetaForHost: (id: string, hostId: string) =>
        id === localWorktreeId && hostId === 'local' ? meta : undefined,
      getGitHubCache: () => ({
        pr: { [`${repo.path}::feat`]: { data: prData, fetchedAt: 1 } },
        issue: {}
      }),
      getProjectGroups: () => [projectGroup],
      getFolderWorkspaces: () => [folder],
      getBots: () => []
    } as unknown as RuntimeStore
    const scan = () =>
      buildRuntimeWorktreePsSummaries({
        store,
        resolvedWorktrees: worktrees,
        platformByRepoId: new Map([['repo-1', 'linux']]),
        baseRowMemo: memo
      })

    const gitKey = runtimeWorktreePsRowKey({ worktreeId: worktrees[0]!.id, hostId: 'local' })
    const folderKey = runtimeWorktreePsRowKey({
      worktreeId: `folder:${folder.id}`,
      hostId: 'local'
    })
    const first = scan()
    expect(scan().get(gitKey)).toBe(first.get(gitKey))
    expect(scan().get(folderKey)).toBe(first.get(folderKey))

    const assertBusted = (key: string, mutate: () => void) => {
      const prev = scan().get(key)!
      mutate()
      const next = scan().get(key)!
      expect(next).not.toBe(prev)
      expect(readWorktreePsRowToken(next)).not.toBe(readWorktreePsRowToken(prev))
    }
    assertBusted(gitKey, () => {
      repo.displayName = 'Repo Renamed'
    })
    assertBusted(gitKey, () => {
      repo.kind = 'folder'
    })
    repo.kind = 'git'
    assertBusted(gitKey, () => {
      meta = { ...meta, comment: 'edited' }
    })
    assertBusted(gitKey, () => {
      meta.instanceId = 'inst-2'
    })
    assertBusted(gitKey, () => {
      meta.priorWorktreeIds = ['repo-1::/srv/old']
    })
    assertBusted(gitKey, () => {
      prData.checksStatus = 'success'
    })
    assertBusted(folderKey, () => {
      folder.name = 'Scratch 2'
    })
    assertBusted(folderKey, () => {
      folder.linkedTaskSourceContext = {
        kind: 'task-source',
        provider: 'linear',
        projectId: 'proj-1',
        hostId: 'local'
      }
    })
    assertBusted(folderKey, () => {
      projectGroup.name = 'Group Renamed'
    })

    const prevFolderHost = scan().get(folderKey)!
    folder.executionHostId = 'ssh:remote-1'
    const movedFolder = scan().get(
      runtimeWorktreePsRowKey({ worktreeId: `folder:${folder.id}`, hostId: 'ssh:remote-1' })
    )!
    expect(movedFolder.hostId).toBe('ssh:remote-1')
    expect(readWorktreePsRowToken(movedFolder)).not.toBe(readWorktreePsRowToken(prevFolderHost))
    folder.executionHostId = undefined

    const sshTwin = makeResolvedWorktree({ hostId: 'ssh:remote-1', instanceId: 'inst-ssh' })
    worktrees = [worktrees[0]!, sshTwin]
    const withTwin = scan()
    const twinKey = runtimeWorktreePsRowKey({ worktreeId: sshTwin.id, hostId: 'ssh:remote-1' })
    expect(withTwin.get(gitKey)).toBeDefined()
    expect(withTwin.get(twinKey)).toBeDefined()
    expect(withTwin.get(twinKey)?.hostId).toBe('ssh:remote-1')
    expect(readWorktreePsRowToken(withTwin.get(twinKey))).toBeDefined()
    expect(readWorktreePsRowToken(withTwin.get(twinKey))).not.toBe(
      readWorktreePsRowToken(withTwin.get(gitKey))
    )
    const beforeRemoveToken = readWorktreePsRowToken(withTwin.get(gitKey))
    worktrees = [sshTwin]
    scan()
    worktrees = [makeResolvedWorktree({ instanceId: 'inst-1' }), sshTwin]
    expect(readWorktreePsRowToken(scan().get(gitKey))).not.toBe(beforeRemoveToken)
  })

  it('never mutates frozen base rows during Stage-B COW or disconnected saved-tab scans', () => {
    const memo = new WorktreePsBaseRowMemo()
    const wt = makeResolvedWorktree({ path: '/srv/wt-idle', instanceId: 'i-idle' })
    const summaries = buildRuntimeWorktreePsSummaries({
      store: null,
      resolvedWorktrees: [wt],
      platformByRepoId: new Map([['repo-1', 'linux']]),
      baseRowMemo: memo
    })
    const key = runtimeWorktreePsRowKey({ worktreeId: wt.id, hostId: 'local' })
    const baseRow = Object.freeze(summaries.get(key)!)
    let cowCopies = 0
    const getSummary = (id: string) => {
      if (id !== baseRow.worktreeId) {
        return null
      }
      cowCopies += 1
      const copy: RuntimeWorktreePsSummary = { ...baseRow, agents: [] }
      summaries.set(key, copy)
      return copy
    }
    const baseSessionArgs = {
      summaries,
      repoById: new Map(),
      ptysById: new Map(),
      tabs: new Map(),
      paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
      getTerminalHandlesForPty: () => [],
      getSummary
    }

    // Disconnected saved tab must not trigger COW.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyRuntimeWorktreePsSessionActivity reads only getWorkspaceSession.
    const disconnectedStore = {
      getWorkspaceSession: () => ({
        tabsByWorktree: { [baseRow.worktreeId]: [{ id: 't1', title: 'zsh', ptyId: 'dead' }] },
        activeWorktreeId: null
      })
    } as unknown as RuntimeStore
    applyRuntimeWorktreePsSessionActivity({ ...baseSessionArgs, store: disconnectedStore })
    expect(cowCopies).toBe(0)
    expect(summaries.get(key)).toBe(baseRow)

    // Frozen base row passes through attachRuntimeWorktreeAgentRows untouched.
    attachRuntimeWorktreeAgentRows({
      summaries,
      terminalTitleEvidenceByRow: new Map(),
      rowSources: new Map(),
      orchestrationByPaneKey: {},
      getSummary
    })
    expect(summaries.get(key)).toBe(baseRow)
    expect(readWorktreePsRowToken(summaries.get(key))).toBeTypeOf('number')

    // Active worktree clones via COW, drops token, and leaves the frozen base row untouched.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyRuntimeWorktreePsSessionActivity reads only getWorkspaceSession.
    const activeStore = {
      getWorkspaceSession: () => ({ activeWorktreeId: baseRow.worktreeId })
    } as unknown as RuntimeStore
    applyRuntimeWorktreePsSessionActivity({ ...baseSessionArgs, store: activeStore })
    expect(cowCopies).toBe(1)
    expect(summaries.get(key)).not.toBe(baseRow)
    expect(summaries.get(key)!.isActive).toBe(true)
    expect(baseRow.isActive).toBe(false)
    expect(readWorktreePsRowToken(summaries.get(key))).toBeUndefined()
  })
})
