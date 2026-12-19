import { describe, expect, it } from 'vitest'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'
import { listPluginProjectGroups, listPluginProjects } from './plugin-host-workspace-list'
import { PLUGIN_HOST_API_1_11_SINCE } from '../../../../shared/plugins/workers/plugin-host-api-1-11'
import { PLUGIN_HOST_API_MINOR_SINCE } from '../../../../shared/plugins/workers/plugin-host-api-releases'
import { PLUGIN_PROJECT_GROUP_API } from '../../../../shared/plugins/workers/plugin-host-api-project-groups'
import { pluginHostMethodRelease } from '../../../../shared/plugins/workers/plugin-host-api-releases'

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

  it('normalizes an empty parent id to null, matching the root order it earns', async () => {
    const call = callWith(async (method) => {
      expect(method).toBe('projectGroup.list')
      return {
        groups: [
          { id: 'group-a', name: 'A', parentGroupId: '', rootProjectOrder: 5, tabOrder: 10 },
          { id: 'group-b', name: 'B', parentGroupId: 'group-a', tabOrder: 3 }
        ]
      }
    })

    await expect(listPluginProjectGroups(call)).resolves.toEqual({
      groups: [
        { id: 'group-a', name: 'A', parentGroupId: null, order: 5, tabOrder: 10 },
        { id: 'group-b', name: 'B', parentGroupId: 'group-a', order: 3, tabOrder: 3 }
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

  it('normalizes a project without a stored group to projectGroupId null', async () => {
    const call = callWith(async (method) => {
      expect(method).toBe('repo.list')
      return {
        repos: [
          { id: 'repo-b', displayName: 'B', path: '/repo/b' },
          { id: 'repo-c', displayName: 'C', path: '/repo/c', projectGroupId: null }
        ]
      }
    })

    const result = await listPluginProjects(call)
    // Both ungrouped shapes present the same row: the field is always a string or null.
    expect(result.projects[0].projectGroupId).toBeNull()
    expect(result.projects[1].projectGroupId).toBeNull()
    expect('projectGroupOrder' in result.projects[0]).toBe(false)
  })
})

describe('host api 1.11 release', () => {
  it('registers the Orca release an unguarded projectGroup.list call needs', () => {
    const spec = PLUGIN_PROJECT_GROUP_API['projectGroup.list']
    expect(pluginHostMethodRelease(spec, 'worker')).toBe(PLUGIN_HOST_API_1_11_SINCE)
    expect(PLUGIN_HOST_API_MINOR_SINCE[11]).toBe(PLUGIN_HOST_API_1_11_SINCE)
  })
})
