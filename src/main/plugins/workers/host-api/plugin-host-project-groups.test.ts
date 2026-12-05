import { describe, expect, it } from 'vitest'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'
import { listPluginProjectGroups, listPluginProjects } from './plugin-host-workspace-list'

function callWith(answer: (method: string, params: unknown) => unknown): PluginRuntimeRpc {
  return async (method, params) => answer(method, params)
}

describe('listPluginProjectGroups', () => {
  it('returns only bounded group metadata in the runtime order', async () => {
    const call = callWith(async (method) => {
      expect(method).toBe('projectGroup.list')
      return {
        groups: [
          { id: 'group-a', name: 'A', parentGroupId: null, rootProjectOrder: 2, tabOrder: 10 },
          { id: 'group-b', name: 'B', parentGroupId: 'group-a', tabOrder: 3 },
          { id: 'group-c', name: 'C', parentGroupId: null, tabOrder: 20 }
        ]
      }
    })

    await expect(listPluginProjectGroups(call)).resolves.toEqual({
      groups: [
        { id: 'group-a', name: 'A', parentGroupId: null, order: 2, tabOrder: 10 },
        { id: 'group-b', name: 'B', parentGroupId: 'group-a', order: 3, tabOrder: 3 },
        { id: 'group-c', name: 'C', parentGroupId: null, order: null, tabOrder: 20 }
      ]
    })
  })
})

describe('listPluginProjects', () => {
  it('keeps optional group fields from repo.list on project rows', async () => {
    const call = callWith(async (method) => {
      expect(method).toBe('repo.list')
      return {
        repos: [
          {
            id: 'repo-a',
            displayName: 'A',
            path: '/repo/a',
            projectGroupId: 'group-a',
            projectGroupOrder: 4
          }
        ]
      }
    })

    const result = await listPluginProjects(call)
    expect(result.projects[0]).toMatchObject({
      projectGroupId: 'group-a',
      projectGroupOrder: 4
    })
  })
})
