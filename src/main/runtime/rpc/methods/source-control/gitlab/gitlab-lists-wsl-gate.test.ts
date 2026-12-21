// A paired client's GitLab list read must not boot the stopped WSL distro its glab runs in (E9);
// the client's Refresh or Retry carries the wake.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../../../wsl/discovery/wsl-background-distro-gate'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const reads = vi.hoisted(() => ({
  listMergeRequests: vi.fn(async () => ({
    items: [],
    page: 1,
    perPage: 20,
    totalCount: 0,
    totalPages: 0
  })),
  listIssues: vi.fn(async () => ({ items: [], totalPages: 0 })),
  listWorkItems: vi.fn(async () => ({
    items: [],
    page: 1,
    perPage: 20,
    totalCount: 0,
    totalPages: 0
  }))
}))
vi.mock('../../../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../../../gitlab/merge-requests/merge-request-list', () => ({
  listMergeRequests: reads.listMergeRequests
}))
vi.mock('../../../../../gitlab/issues/gitlab-issue-queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listIssues: reads.listIssues
}))
vi.mock('../../../../../gitlab/work-items/work-item-queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listWorkItems: reads.listWorkItems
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
  for (const read of Object.values(reads)) {
    read.mockClear()
  }
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

function call(name: string, raw: Record<string, unknown>): Promise<unknown> {
  const method = GITLAB_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list reads use only these three deps.
  const runtime = new RuntimeGitLabQueryCommands({
    resolveRepo: async () => repo,
    getLocalGitArgs: () => [{ wslDistro: 'Ubuntu' }],
    recordProjectRecent: () => {}
  } as unknown as ConstructorParameters<typeof RuntimeGitLabQueryCommands>[0])
  type Context = Parameters<typeof method.handler>[1]
  return method.handler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parsed by the named method's own schema; the lookup by name widens it to every GitLab method's params.
    method.params.parse({ repo: 'id:repo-1', ...raw }) as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the runtime's list command.
    { runtime } as unknown as Context
  )
}

const lists = [
  ['gitlab.listMRs', reads.listMergeRequests],
  ['gitlab.listIssues', reads.listIssues],
  ['gitlab.listWorkItems', reads.listWorkItems]
] as const

it.each(lists)(
  "refuses a client's passive %s while glab's WSL distro is stopped, without running glab",
  async (name, read) => {
    await expect(call(name, {})).rejects.toThrow("WSL distro 'Ubuntu' is not running.")
    expect(read).not.toHaveBeenCalled()
  }
)

it.each(lists)(
  "reads %s when the client's Refresh asks to start the distro",
  async (name, read) => {
    await call(name, { wakeWslDistro: true })
    expect(read).toHaveBeenCalled()
  }
)
