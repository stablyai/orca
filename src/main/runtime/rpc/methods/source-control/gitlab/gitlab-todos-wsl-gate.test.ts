// A paired client's GitLab todos read must not boot the stopped WSL distro its glab runs in (E9),
// as desktop's gitlab:todos refuses it; the client's Refresh or Retry carries the wake.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../../../wsl/discovery/wsl-background-distro-gate'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const { listTodos } = vi.hoisted(() => ({ listTodos: vi.fn(async () => []) }))
vi.mock('../../../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../../../gitlab/work-items/work-item-queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listTodos
}))

import { GITLAB_METHODS } from './gitlab'
import { RuntimeGitLabQueryCommands } from '../../../../integrations/gitlab/runtime-gitlab-query-commands'
import { resetWslStoppedDistroHoldsForTests } from '../../../../../wsl/filesystem/wsl-stopped-distro-hold'

const platform = process.platform
const repo: Repo = {
  id: 'repo-1',
  path: 'C:\\src\\app',
  displayName: 'app',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
  listTodos.mockClear()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

function callTodos(raw: Record<string, unknown>): Promise<unknown> {
  const method = GITLAB_METHODS.find((entry) => entry.name === 'gitlab.todos')!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the todos read uses only these three deps.
  const runtime = new RuntimeGitLabQueryCommands({
    resolveRepo: async () => repo,
    getLocalGitArgs: () => [{ wslDistro: 'Ubuntu' }],
    recordProjectRecent: () => {}
  } as unknown as ConstructorParameters<typeof RuntimeGitLabQueryCommands>[0])
  type Context = Parameters<typeof method.handler>[1]
  return method.handler(
    method.params.parse({ repo: 'id:repo-1', ...raw }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only runtime.listGitLabRepoTodos.
    { runtime } as unknown as Context
  )
}

it("refuses a client's passive todos read while glab's WSL distro is stopped, without running glab", async () => {
  await expect(callTodos({})).rejects.toThrow("WSL distro 'Ubuntu' is not running.")
  expect(listTodos).not.toHaveBeenCalled()
})

it("reads todos when the client's Refresh asks to start the distro", async () => {
  await expect(callTodos({ wakeWslDistro: true })).resolves.toEqual([])
  expect(listTodos).toHaveBeenCalled()
})
