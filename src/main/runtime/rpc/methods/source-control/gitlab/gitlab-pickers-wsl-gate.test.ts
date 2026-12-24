// A paired client's label or reviewer picker read must not boot the stopped WSL distro its glab runs in (E9),
// as desktop's gitlab:listLabels and gitlab:listAssignableUsers refuse it; the picker tap carries the wake.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../../../wsl/discovery/wsl-background-distro-gate'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const { listLabels, listAssignableUsers } = vi.hoisted(() => ({
  listLabels: vi.fn(async () => []),
  listAssignableUsers: vi.fn(async () => [])
}))
vi.mock('../../../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock(
  '../../../../../gitlab/projects/project-label-and-member-lookup',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    listLabels,
    listAssignableUsers
  })
)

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
  listLabels.mockClear()
  listAssignableUsers.mockClear()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

function callPicker(name: string, raw: Record<string, unknown>): Promise<unknown> {
  const method = GITLAB_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the picker reads use only these three deps.
  const runtime = new RuntimeGitLabQueryCommands({
    resolveRepo: async () => repo,
    getLocalGitArgs: () => [{ wslDistro: 'Ubuntu' }],
    recordProjectRecent: () => {}
  } as unknown as ConstructorParameters<typeof RuntimeGitLabQueryCommands>[0])
  type Context = Parameters<typeof method.handler>[1]
  return method.handler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both picker methods take a repo selector plus wakeWslDistro.
    method.params.parse({ repo: 'id:repo-1', ...raw }) as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only the runtime's picker methods.
    { runtime } as unknown as Context
  )
}

describe.each([
  ['gitlab.listLabels', listLabels],
  ['gitlab.listAssignableUsers', listAssignableUsers]
])('%s', (name, read) => {
  it("refuses a client's passive read while glab's WSL distro is stopped, without running glab", async () => {
    await expect(callPicker(name, {})).rejects.toThrow("WSL distro 'Ubuntu' is not running.")
    expect(read).not.toHaveBeenCalled()
  })

  it("reads when the client's picker tap asks to start the distro", async () => {
    await expect(callPicker(name, { wakeWslDistro: true })).resolves.toEqual([])
    expect(read).toHaveBeenCalled()
  })
})
