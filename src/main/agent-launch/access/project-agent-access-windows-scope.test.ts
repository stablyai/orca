import type * as Path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentAccessDenial } from '../../../shared/agent-accounts/access/agent-access-policy'
import { projectAgentAccessScope, type AgentAccessScopeStore } from './project-agent-access-scope'
import { assertProjectAgentAccess, assertProjectAgentAllowed } from './project-agent-access'
import type { AgentAccessPolicy } from '../../../shared/agent-accounts/access/agent-access-policy'

const files = vi.hoisted(() => ({
  paths: new Set<string>(),
  denied: new Set<string>(),
  identities: new Map<string, { dev: bigint; ino: bigint }>(),
  inspect: vi.fn<() => void>()
}))

vi.mock('node:path', async (original) => {
  const path = await original<typeof Path>()
  return {
    ...path,
    dirname: path.win32.dirname,
    isAbsolute: path.win32.isAbsolute,
    relative: path.win32.relative,
    sep: path.win32.sep
  }
})
vi.mock('node:fs/promises', () => ({
  realpath: async (path: string) => {
    files.inspect()
    if (files.denied.has(path)) {
      throw Object.assign(new Error('synthetic access denied'), { code: 'EACCES' })
    }
    if (!files.paths.has(path)) {
      throw Object.assign(new Error('outside synthetic filesystem'), { code: 'ENOENT' })
    }
    return path
  },
  stat: async (path: string, options: { bigint: boolean }) => {
    const identity = files.identities.get(path)
    if (!identity || options.bigint !== true) {
      throw Object.assign(new Error('synthetic identity unavailable'), { code: 'EACCES' })
    }
    return { ...identity, isDirectory: () => true }
  }
}))

afterEach(() => {
  files.paths.clear()
  files.denied.clear()
  files.identities.clear()
  files.inspect.mockReset()
})

const root = 'C:\\synthetic\\Project'
const store: AgentAccessScopeStore = {
  getRepos: () => [{ id: 'repo', path: root }],
  getProjects: () => [
    { id: 'allowed-project', sourceRepoIds: ['repo'] },
    {
      id: 'source-project',
      sourceRepoIds: [],
      members: [{ id: 'source', displayName: 'Source', kind: 'folder', sourcePath: root }]
    }
  ],
  getWorktreeMeta: () => ({})
}
const policy = { projects: {}, accounts: { codex: { saved: ['allowed-project'] } } }

it.each(['repository', 'folder member'])(
  'ignores a missing %s but refuses a floating launch when its root cannot be inspected',
  async (kind) => {
    const cwd = 'C:\\synthetic\\work'
    files.paths.add(cwd)
    const source: AgentAccessScopeStore =
      kind === 'repository'
        ? { ...store, getProjects: () => [{ id: 'project', sourceRepoIds: ['repo'] }] }
        : { ...store, getRepos: () => [] }
    expect((await projectAgentAccessScope(source, '', cwd)).projectIds).toEqual([])
    files.denied.add(root)
    await expect(projectAgentAccessScope(source, '', cwd)).rejects.toMatchObject({ code: 'EACCES' })
  }
)

it('does not grant an allowed project through a distinct case-sensitive Windows sibling', async () => {
  const sibling = 'C:\\synthetic\\project'
  files.paths.add(root).add(sibling)
  files.identities.set(root, { dev: 1n, ino: 11n }).set(sibling, { dev: 1n, ino: 22n })
  const scope = await projectAgentAccessScope(store, '', sibling)
  expect(scope.projectIds).toEqual([])
  expect(agentAccessDenial({ policy, ...scope, agent: 'codex', accountId: 'saved' })).toBe(
    'This agent account is restricted to other projects.'
  )
  await expect(projectAgentAccessScope(store, `repo::${root}`, sibling)).rejects.toThrow(
    'outside the selected workspace'
  )
})

it('keeps exact descendants and casing aliases proven to name the same Windows directory in scope', async () => {
  const child = `${root}\\child`
  files.paths.add(root).add(child)
  expect((await projectAgentAccessScope(store, '', child)).projectIds).toEqual([
    'allowed-project',
    'source-project'
  ])
  const alias = 'c:\\synthetic\\project'
  const aliasChild = `${alias}\\child`
  files.paths.add(aliasChild)
  files.identities.set(root, { dev: 1n, ino: 11n }).set(alias, { dev: 1n, ino: 11n })
  expect((await projectAgentAccessScope(store, `repo::${root}`, aliasChild)).projectIds).toEqual([
    'allowed-project',
    'source-project'
  ])
})

it('refuses ambiguous Windows ownership when directory identity cannot be established', async () => {
  const alias = 'C:\\synthetic\\project'
  files.paths.add(root).add(alias)
  files.identities.set(root, { dev: 1n, ino: 11n })
  await expect(projectAgentAccessScope(store, '', alias)).rejects.toMatchObject({ code: 'EACCES' })
  files.identities.set(root, { dev: 1n, ino: 0n }).set(alias, { dev: 1n, ino: 0n })
  await expect(projectAgentAccessScope(store, '', alias)).rejects.toThrow(
    'canonical directory identity could not be verified'
  )
})

it.each(['repository', 'folder member'])(
  'ignores an unreadable unrelated %s but retains positive account scope and full helper semantics',
  async (kind) => {
    const inaccessible = 'C:\\synthetic\\inaccessible'
    const orphan = 'C:\\synthetic\\orphan'
    files.paths.add(root)
    files.denied.add(inaccessible).add(orphan)
    const currentPolicy: AgentAccessPolicy = {
      projects: {},
      accounts: { ...policy.accounts, claude: { other: ['unrelated-project'] } }
    }
    const source = {
      ...store,
      getRepos: () => [
        ...store.getRepos(),
        { id: 'unrelated', path: inaccessible },
        { id: 'orphan', path: orphan }
      ],
      getProjects: () => [
        ...store.getProjects!(),
        {
          id: 'unrelated-project',
          sourceRepoIds: kind === 'repository' ? ['unrelated'] : [],
          members:
            kind === 'folder member'
              ? [
                  {
                    id: 'hidden',
                    displayName: 'Hidden',
                    kind: 'folder' as const,
                    sourcePath: inaccessible
                  }
                ]
              : []
        }
      ],
      getSettings: () => ({ agentAccessPolicy: currentPolicy })
    }
    const launch = () =>
      assertProjectAgentAccess({
        store: source,
        cwd: root,
        agent: 'codex',
        env: {},
        identity: { accountId: 'saved' }
      })
    await expect(launch()).resolves.toBeUndefined()
    await expect(projectAgentAccessScope(source, '', root)).rejects.toMatchObject({
      code: 'EACCES'
    })
    currentPolicy.projects['unrelated-project'] = { agents: {} }
    await expect(launch()).rejects.toThrow('project ownership could not be verified')
  }
)

it.each([
  ['agent admission', assertProjectAgentAllowed],
  ['account admission', assertProjectAgentAccess]
] as const)(
  'rebuilds filtered scope after a policy gains a project during %s',
  async (_name, assertAccess) => {
    files.paths.add(root)
    let currentPolicy: AgentAccessPolicy = {
      projects: { 'allowed-project': { agents: { codex: {} } } },
      accounts: {}
    }
    const source = {
      ...store,
      getProjects: () => [...store.getProjects!(), { id: 'new-project', sourceRepoIds: ['repo'] }],
      getSettings: () => ({ agentAccessPolicy: currentPolicy })
    }
    files.inspect.mockImplementationOnce(() => {
      currentPolicy = { projects: { 'new-project': { agents: {} } }, accounts: {} }
    })
    await expect(
      assertAccess({
        store: source,
        cwd: root,
        agent: 'codex',
        env: {},
        identity: { accountId: 'saved' }
      })
    ).rejects.toThrow('not allowed in this project')
  }
)

it('keeps relevant ancestor folder projects in filtered scope', async () => {
  const child = 'C:\\synthetic\\child'
  const childId = `other-repo::${child}`
  files.paths.add(root).add(child)
  const source = {
    ...store,
    getFolderWorkspace: () => ({ folderPath: root }),
    getWorkspaceLineage: (key: string) =>
      key === `worktree:${childId}` ? { parentWorkspaceKey: 'folder:parent' as const } : undefined,
    getSettings: () => ({
      agentAccessPolicy: { projects: { 'source-project': { agents: {} } }, accounts: {} }
    })
  }
  await expect(
    assertProjectAgentAccess({
      store: source,
      workspaceId: childId,
      cwd: child,
      agent: 'codex',
      env: {},
      identity: { accountId: 'saved' }
    })
  ).rejects.toThrow('not allowed in this project')
})

it.each([
  ['agent admission', assertProjectAgentAllowed],
  ['account admission', assertProjectAgentAccess]
] as const)('refuses continued policy expansion during %s', async (_name, assertAccess) => {
  files.paths.add(root)
  let generation = 0
  let currentPolicy: AgentAccessPolicy = {
    projects: { 'project-0': { agents: { codex: {} } } },
    accounts: {}
  }
  const source = {
    ...store,
    getProjects: () => {
      generation += 1
      currentPolicy = {
        projects: { [`project-${generation}`]: { agents: { codex: {} } } },
        accounts: {}
      }
      return [0, 1, 2].map((index) => ({ id: `project-${index}`, sourceRepoIds: ['repo'] }))
    },
    getSettings: () => ({ agentAccessPolicy: currentPolicy })
  }
  await expect(
    assertAccess({
      store: source,
      cwd: root,
      agent: 'codex',
      env: {},
      identity: { accountId: 'saved' }
    })
  ).rejects.toThrow('project ownership changed during verification')
})
