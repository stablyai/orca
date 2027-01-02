import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  registerTerminalActivitySource,
  resetActiveWorkspaceLivenessForTests
} from '../../../workspaces/removal/active-workspace-liveness'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { seedRecordedWslMove } from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  prepareStructuredWorkspaceAuthority,
  StructuredWorkspaceUnavailable
} from './structured-workspace-authority'
import { withCatalogReads } from '../../construction/test-context/catalog-reads-fixture'

const NFD_DIR = 'ア\u30d5\u309aリ'
const NFC_DIR = 'ア\u30d7リ'

function storeWithRepos(
  repos: Repo[],
  worktreeMeta: Record<string, Partial<WorktreeMeta>> = {}
): RuntimeStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests only exercise repo and worktree-meta reads.
  return withCatalogReads({
    getRepos: () => repos,
    getAllWorktreeMeta: () => worktreeMeta,
    getWorktreeMeta: (id: string) => worktreeMeta[id],
    getWorktreeMetaForHost: (id: string) => worktreeMeta[id],
    getAllWorktreeMetaForHost: () => worktreeMeta
  }) as unknown as RuntimeStore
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
  const realPlatform = process.platform
  const tempDirs: string[] = []
  afterEach(() => {
    resetActiveWorkspaceLivenessForTests()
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

  it('opens a chat in a missing-folder workspace while something still runs there, and refuses once nothing runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-auth-missing-'))
    tempDirs.push(dir)
    const repoDir = join(dir, 'repo')
    mkdirSync(repoDir)
    const missingPath = join(dir, 'gone-wt')
    const workspaceId = `repo-1::${missingPath}`
    const repo: Repo = {
      id: 'repo-1',
      path: repoDir,
      displayName: 'repo',
      badgeColor: '',
      addedAt: 0
    }
    const store = storeWithRepos([repo], { [workspaceId]: { instanceId: 'inst-1' } })
    const scanRepo = async () => ({
      ok: true as const,
      worktrees: [
        {
          path: repoDir,
          head: 'a',
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: true
        }
      ]
    })
    let live = true
    registerTerminalActivitySource({
      isReady: () => true,
      hasLive: (id) => live && id === workspaceId,
      listActiveForRepo: () => (live ? [workspaceId] : [])
    })

    const active = await prepareStructuredWorkspaceAuthority(
      store,
      { executionHostId: 'local', wslDistro: null, workspaceId, workspaceKind: 'git-worktree' },
      scanRepo
    )
    active.release()

    live = false
    const refused = await prepareStructuredWorkspaceAuthority(
      store,
      { executionHostId: 'local', wslDistro: null, workspaceId, workspaceKind: 'git-worktree' },
      scanRepo
    ).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(StructuredWorkspaceUnavailable)
    expect((refused as StructuredWorkspaceUnavailable).reason).toBe('removed')
  })
})
