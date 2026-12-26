// #83591: listing one repository scanned every registered one, so a single repository on a dead
// network drive held up the list of a healthy one until its scan timed out.
import { beforeEach, expect, it, vi } from 'vitest'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'

const scanRepo = vi.hoisted(() => vi.fn())
vi.mock('./repo-worktree-resolution-scan', () => ({
  scanLocalRepoWorktreesForResolution: scanRepo
}))
vi.mock('electron', () => ({
  BrowserWindow: { fromId: () => null },
  webContents: { fromId: () => null },
  ipcMain: { on: vi.fn(), removeListener: vi.fn(), emit: vi.fn() },
  app: { getPath: () => '/tmp', isPackaged: false }
}))

import { OrcaRuntimeService } from '../../orca-runtime'

const repo = (name: string) => ({
  id: `repo-${name}`,
  path: `/work/${name}`,
  displayName: name,
  badgeColor: 'blue',
  addedAt: 1
})
const [ASKED, PARENT, OFFLINE] = [repo('asked'), repo('parent'), repo('offline')]
const REPOS = [ASKED, PARENT, OFFLINE]
const CHILD_ID = `${ASKED.id}::${ASKED.path}-feature`
const PARENT_ID = `${PARENT.id}::${PARENT.path}`

const rows = (path: string): GitWorktreeInfo[] => [
  { path, head: 'abc', branch: 'main', isBare: false, isMainWorktree: true },
  { path: `${path}-feature`, head: 'def', branch: 'feature', isBare: false, isMainWorktree: false }
]

function createRuntime(repos = REPOS): OrcaRuntimeService {
  const meta: Record<string, Record<string, unknown>> = {
    [CHILD_ID]: { hostId: 'local', instanceId: 'child-instance' },
    [PARENT_ID]: { hostId: 'local', instanceId: 'parent-instance' }
  }
  const store = {
    getRepo: (id: string) => repos.find((candidate) => candidate.id === id),
    getRepos: () => repos,
    getProjects: () => [],
    getSettings: () => ({ workspaceDir: '/tmp/workspaces' }),
    getGitHubCache: () => undefined,
    getAllWorktreeMeta: () => meta,
    getWorktreeMeta: (id: string) => meta[id],
    setWorktreeMeta: ({ id }: { id: string }, updates: Record<string, unknown>) =>
      (meta[id] = { ...meta[id], ...updates }),
    removeWorktreeMeta: vi.fn(),
    getAllWorktreeLineage: () => ({
      [CHILD_ID]: {
        worktreeId: CHILD_ID,
        worktreeInstanceId: 'child-instance',
        parentWorktreeId: PARENT_ID,
        parentWorktreeInstanceId: 'parent-instance',
        origin: 'manual',
        capture: { source: 'manual-action', confidence: 'explicit' },
        createdAt: 1
      }
    }),
    getAllWorkspaceLineage: () => ({}),
    removeWorktreeLineage: vi.fn(),
    removeWorkspaceLineage: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double: the stub carries only the fields this test reads
  return new OrcaRuntimeService(store as never)
}

beforeEach(() => {
  scanRepo.mockReset()
  // A repository on a dead network drive never answers.
  scanRepo.mockImplementation((path: string) =>
    path === OFFLINE.path
      ? new Promise(() => {})
      : Promise.resolve({ ok: true, worktrees: rows(path) })
  )
})

it('lists one repository without scanning an unrelated offline one', async () => {
  const { worktrees } = await createRuntime().listManagedWorktrees(`id:${ASKED.id}`)

  expect(worktrees.map(({ path }) => path).toSorted()).toEqual([
    ASKED.path,
    `${ASKED.path}-feature`
  ])
  // Its parent lives in another repository, which the scoped list still has to read.
  expect(worktrees.find(({ id }) => id === CHILD_ID)?.parentWorktreeId).toBe(PARENT_ID)
  expect(scanRepo.mock.calls.map(([path]) => path)).not.toContain(OFFLINE.path)
})

it('refuses an unknown repository before any scan', async () => {
  // Scans are shared in the process, so this needs a repository the case above did not scan.
  const runtime = createRuntime([repo('unscanned')])
  await expect(runtime.listManagedWorktrees('id:missing')).rejects.toThrow('repo_not_found')
  expect(scanRepo).not.toHaveBeenCalled()
})
