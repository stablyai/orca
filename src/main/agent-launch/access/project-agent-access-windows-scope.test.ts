import type * as Path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentAccessDenial } from '../../../shared/agent-accounts/access/agent-access-policy'
import { projectAgentAccessScope, type AgentAccessScopeStore } from './project-agent-access-scope'

const files = vi.hoisted(() => ({
  paths: new Set<string>(),
  denied: new Set<string>(),
  identities: new Map<string, { dev: bigint; ino: bigint }>()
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
