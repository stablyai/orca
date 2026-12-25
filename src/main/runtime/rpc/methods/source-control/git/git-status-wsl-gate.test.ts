// A paired client's git.status poll must not boot the stopped WSL distro a project's Git runs in
// (E9), as desktop's git:status refuses it; the client's switch or Retry carries the wake.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../../../wsl/discovery/wsl-background-distro-gate'
import type { RuntimeGitTarget } from '../../../../integrations/git/runtime-git-command-target'

const { getStatus } = vi.hoisted(() => ({
  getStatus: vi.fn(async () => ({ entries: [], conflictOperation: 'unknown' as const }))
}))
vi.mock('../../../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../../../git/source-control/status/status-read', () => ({ getStatus }))

import { GIT_STATUS_METHODS } from './git-status-methods'
import { RuntimeGitStatusCommands } from '../../../../integrations/git/runtime-git-status-commands'
import { resetWslStoppedDistroHoldsForTests } from '../../../../../wsl/filesystem/wsl-stopped-distro-hold'

const platform = process.platform
const PATH = 'C:\\src\\app'
const git = { path: PATH, head: 'HEAD', branch: '', isBare: false, isMainWorktree: true }
const target: RuntimeGitTarget = {
  worktree: {
    ...git,
    git,
    id: `repo-1::${PATH}`,
    repoId: 'repo-1',
    displayName: 'app',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  },
  executionHostId: 'local',
  localGitOptions: { wslDistro: 'Ubuntu' }
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
  getStatus.mockClear()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

function callStatus(params: Record<string, unknown>): Promise<unknown> {
  const method = GIT_STATUS_METHODS.find((entry) => entry.name === 'git.status')!
  const runtime = new RuntimeGitStatusCommands({
    resolveRuntimeGitTarget: async () => target,
    getRuntimeSettings: () => ({})
  })
  type Context = Parameters<typeof method.handler>[1]
  return method.handler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are already-parsed git.status params.
    { worktree: `id:${target.worktree.id}`, ...params } as Parameters<typeof method.handler>[0],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only runtime.getRuntimeGitStatus.
    { runtime } as unknown as Context
  )
}

it.each([{}, { admissionTier: 'status' }])(
  "refuses a client's status poll %o while the project's WSL distro is stopped",
  async (params) => {
    await expect(callStatus(params)).rejects.toThrow("WSL distro 'Ubuntu' is not running.")
    expect(getStatus).not.toHaveBeenCalled()
  }
)

it("reads status when the client's Retry asks to start the distro", async () => {
  await expect(callStatus({ admissionTier: 'interactive', wakeWslDistro: true })).resolves.toEqual({
    entries: [],
    conflictOperation: 'unknown'
  })
})
