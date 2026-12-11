import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  MOVED_REPO_WORKTREE_ID,
  seedRecordedWslMove
} from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  prepareStructuredWorkspaceAuthority,
  StructuredWorkspaceUnavailable
} from './structured-workspace-authority'

const NFD_DIR = 'ア\u30d5\u309aリ'
const NFC_DIR = 'ア\u30d7リ'

function storeWithRepos(
  repos: Repo[],
  worktreeMeta: Record<string, Partial<WorktreeMeta>> = {}
): RuntimeStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests only exercise repo and worktree-meta reads.
  return {
    getRepos: () => repos,
    getAllWorktreeMeta: () => worktreeMeta,
    getWorktreeMeta: (id: string) => worktreeMeta[id],
    getWorktreeMetaForHost: (id: string) => worktreeMeta[id],
    getAllWorktreeMetaForHost: () => worktreeMeta
  } as unknown as RuntimeStore
}

async function revealFailure(store: RuntimeStore) {
  const error = await prepareStructuredWorkspaceAuthority(
    store,
    {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'repo-1::/work/app',
      workspaceKind: 'git-worktree'
    },
    () => Promise.reject(new Error('unreachable'))
  ).catch((caught: unknown) => caught)
  if (!(error instanceof StructuredWorkspaceUnavailable)) {
    throw new Error(`expected a workspace refusal, got ${String(error)}`)
  }
  return { reason: error.reason, workspaceKind: error.workspaceKind }
}

describe('prepareStructuredWorkspaceAuthority', () => {
  it('reports a project no host registers as removed, not as retry-later', async () => {
    expect(await revealFailure(storeWithRepos([]))).toEqual({
      reason: 'removed',
      workspaceKind: 'project'
    })
  })

  const realPlatform = process.platform
  const tempDirs: string[] = []
  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps an unresolved owner retryable while another host still registers the repo', async () => {
    const sshTwin: Repo = {
      id: 'repo-1',
      path: '/work/app',
      displayName: 'app',
      badgeColor: '',
      addedAt: 0,
      connectionId: 'box'
    }
    expect(await revealFailure(storeWithRepos([sshTwin]))).toEqual({
      reason: 'unknown',
      workspaceKind: undefined
    })
  })

  it('admits a local macOS NFD chat location when git and metadata spell the checkout in NFC', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    const repo: Repo = {
      id: 'repo-1',
      path: `/v/${NFC_DIR}`,
      displayName: NFC_DIR,
      badgeColor: '',
      addedAt: 0
    }
    const nfcId = `repo-1::/v/${NFC_DIR}/task`
    const nfdId = `repo-1::/v/${NFD_DIR}/task`
    const authority = await prepareStructuredWorkspaceAuthority(
      storeWithRepos([repo], { [nfcId]: { displayName: 'task', instanceId: 'inst-1' } }),
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: nfdId,
        workspaceKind: 'git-worktree'
      },
      async () => ({
        ok: true,
        worktrees: [
          {
            path: `/v/${NFC_DIR}`,
            head: 'a',
            branch: 'refs/heads/main',
            isBare: false,
            isMainWorktree: true
          },
          {
            path: `/v/${NFC_DIR}/task`,
            head: 'b',
            branch: 'refs/heads/task',
            isBare: false,
            isMainWorktree: false
          }
        ]
      })
    )
    expect(authority.current()).toBe(true)
    authority.release()
  })

  it('keeps Unicode NFD and NFC checkouts distinct on remote SSH hosts even from macOS', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    const sshRepo: Repo = {
      id: 'repo-1',
      path: `/v/${NFC_DIR}`,
      displayName: NFC_DIR,
      badgeColor: '',
      addedAt: 0,
      connectionId: 'box'
    }
    const error = await prepareStructuredWorkspaceAuthority(
      storeWithRepos([sshRepo]),
      {
        executionHostId: 'ssh:box',
        wslDistro: null,
        workspaceId: `repo-1::/v/${NFD_DIR}/task`,
        workspaceKind: 'git-worktree'
      },
      async () => ({
        ok: true,
        worktrees: [
          {
            path: `/v/${NFC_DIR}/task`,
            head: 'b',
            branch: 'refs/heads/task',
            isBare: false,
            isMainWorktree: false
          }
        ]
      })
    ).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(StructuredWorkspaceUnavailable)
    if (!(error instanceof StructuredWorkspaceUnavailable)) {
      throw new Error(`expected StructuredWorkspaceUnavailable, got ${String(error)}`)
    }
    expect(error.reason).toBe('unknown')
  })

  it('admits a folder-upgraded git repo whose workspace id retains the pre-upgrade symlink path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-folder-upgrade-auth-'))
    tempDirs.push(root)
    const gitRoot = join(root, 'real-repo')
    const linkPath = join(root, 'folder-link')
    mkdirSync(gitRoot)
    symlinkSync(gitRoot, linkPath)
    const repo: Repo = {
      id: 'repo-1',
      kind: 'git',
      path: linkPath,
      folderUpgradeGitRootPath: gitRoot,
      displayName: 'folder-link',
      badgeColor: '',
      addedAt: 0
    }
    const authority = await prepareStructuredWorkspaceAuthority(
      storeWithRepos([repo]),
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: `repo-1::${linkPath}`,
        workspaceKind: 'git-worktree'
      },
      async () => ({
        ok: true,
        worktrees: [
          {
            path: gitRoot,
            head: 'a',
            branch: 'refs/heads/main',
            isBare: false,
            isMainWorktree: true
          }
        ]
      })
    )
    expect(authority.current()).toBe(true)
    authority.release()
  })

  it("admits a moved project's chat workspace from the record once its retained row is gone", async () => {
    const seeded = await seedRecordedWslMove()
    try {
      // Only the host's row of the moved project is left, as after the retained row's purge.
      const hostRow: Repo = {
        id: 'repo-1',
        path: '/home/dev/repo-1',
        displayName: 'repo-1',
        badgeColor: '',
        addedAt: 0,
        executionHostId: 'runtime:wsl-ubuntu'
      }
      const authority = await prepareStructuredWorkspaceAuthority(
        storeWithRepos([hostRow]),
        {
          executionHostId: 'local',
          wslDistro: 'Ubuntu',
          workspaceId: MOVED_REPO_WORKTREE_ID,
          workspaceKind: 'git-worktree'
        },
        () => Promise.reject(new Error('a moved project is never scanned here'))
      )
      expect(authority.current()).toBe(true)
      authority.release()
    } finally {
      seeded.cleanup()
    }
  })

  it("refuses a moved project's id at a path this computer never reached it by", async () => {
    const seeded = await seedRecordedWslMove()
    try {
      for (const workspaceId of ['repo-1::/home/dev/repo-1', 'repo-1::/anything']) {
        const refused = await prepareStructuredWorkspaceAuthority(
          storeWithRepos([]),
          { executionHostId: 'local', wslDistro: null, workspaceId, workspaceKind: 'git-worktree' },
          () => Promise.reject(new Error('unreachable'))
        ).catch((error: unknown) => error)
        expect(refused).toBeInstanceOf(StructuredWorkspaceUnavailable)
      }
    } finally {
      seeded.cleanup()
    }
  })
})
