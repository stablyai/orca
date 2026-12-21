// A paired client's Git mutation is a user act (E9): it runs on a stopped WSL distro, and the
// client's next passive read is admitted rather than refused on the stale "stopped" answer.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../../../wsl/discovery/wsl-background-distro-gate'
import type { RuntimeGitTarget } from '../../../../integrations/git/runtime-git-command-target'

// Any Git run in the distro boots it, as a 9P touch would.
const wsl = vi.hoisted(() => ({ running: false }))
const { providerRead } = vi.hoisted(() => ({
  providerRead: async () => {
    wsl.running = true
    return 'read'
  }
}))
vi.mock('../../../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => (wsl.running ? 'running' : 'stopped')
}))
vi.mock('../../../../../providers/execution-host-provider-dispatch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveGitRouteForHost: () => ({
    kind: 'local',
    createProvider: () => new Proxy({}, { get: () => providerRead })
  })
}))

import { GIT_METHODS } from './git'
import { RuntimeGitCommands } from '../../../../integrations/git/orca-runtime-git'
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
  wsl.running = false
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

const host = { resolveRuntimeGitTarget: async () => target, getRuntimeSettings: () => ({}) }
const runtime = new RuntimeGitCommands(host)

function call(name: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const method = GIT_METHODS.find((entry) => entry.name === name)!
  type Handler = (params: unknown, context: unknown) => Promise<unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call passes that method's parsed params and the runtime reads it uses.
  const handler = method.handler as unknown as Handler
  return handler({ worktree: `id:${target.worktree.id}`, ...params }, { runtime })
}

it("runs a client's stage on a stopped distro and admits its next passive read", async () => {
  await expect(call('git.conflictOperation')).rejects.toThrow("WSL distro 'Ubuntu' is not running.")
  await expect(call('git.stage', { filePath: 'a.ts' })).resolves.toEqual({ ok: true })
  await expect(call('git.conflictOperation')).resolves.toBe('read')
})
