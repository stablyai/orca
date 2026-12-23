// A paired client's Git reads must not boot the stopped WSL distro a project's Git runs in (E9);
// only a read the client marks as a user act may start it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../../../wsl/discovery/wsl-background-distro-gate'
import type { RuntimeGitTarget } from '../../../../integrations/git/runtime-git-command-target'

const { providerRead } = vi.hoisted(() => ({ providerRead: vi.fn(async () => 'read') }))
vi.mock('../../../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../../../providers/execution-host-provider-dispatch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveGitRouteForHost: () => ({
    kind: 'local',
    createProvider: () => new Proxy({}, { get: () => providerRead })
  })
}))

import { GIT_METHODS } from './git'
import { RuntimeGitDiffCommands } from '../../../../integrations/git/runtime-git-diff-commands'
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
  providerRead.mockClear()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

function call(name: string, params: Record<string, unknown>): Promise<unknown> {
  const method = GIT_METHODS.find((entry) => entry.name === name)!
  const host = { resolveRuntimeGitTarget: async () => target, getRuntimeSettings: () => ({}) }
  const diff = new RuntimeGitDiffCommands(host)
  const status = new RuntimeGitStatusCommands(host)
  const runtime = {
    getRuntimeGitDiff: diff.getRuntimeGitDiff.bind(diff),
    getRuntimeGitBranchCompare: diff.getRuntimeGitBranchCompare.bind(diff),
    getRuntimeGitBlame: diff.getRuntimeGitBlame.bind(diff),
    getRuntimeGitRemoteFileUrl: diff.getRuntimeGitRemoteFileUrl.bind(diff),
    getRuntimeGitHistory: status.getRuntimeGitHistory.bind(status),
    listRuntimeGitLocalBranches: status.listRuntimeGitLocalBranches.bind(status)
  }
  type Handler = (params: unknown, context: unknown) => Promise<unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case passes that method's parsed params and the runtime reads it uses.
  const handler = method.handler as unknown as Handler
  return handler({ worktree: `id:${target.worktree.id}`, ...params }, { runtime })
}

const DIFF = { filePath: 'a.ts', staged: false }
const REMOTE_URL = { relativePath: 'a.ts', line: 1 }

it.each([
  ['git.branchCompare', { baseRef: 'origin/main', admissionTier: 'background' }],
  ['git.blame', { filePath: 'a.ts' }],
  ['git.diff', DIFF],
  ['git.history', {}],
  ['git.localBranches', {}],
  ['git.remoteFileUrl', REMOTE_URL]
])("refuses a client's %s while the project's WSL distro is stopped", async (name, params) => {
  await expect(call(name, params)).rejects.toThrow("WSL distro 'Ubuntu' is not running.")
  expect(providerRead).not.toHaveBeenCalled()
})

it.each([
  ['git.diff', DIFF],
  ['git.history', {}],
  ['git.localBranches', {}],
  ['git.remoteFileUrl', REMOTE_URL]
])('reads %s when the client marks it a user act', async (name, params) => {
  await expect(call(name, { ...params, wakeWslDistro: true })).resolves.toBe('read')
})
