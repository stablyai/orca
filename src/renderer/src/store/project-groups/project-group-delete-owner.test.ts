// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createProjectGroup } from '../../../../shared/project/groups/project-groups'
import { createTestStore } from '../testing/app-store-test-fixture'

it('keeps a local group when the remote group being confirmed has disappeared', async () => {
  const store = createTestStore()
  const local = {
    ...createProjectGroup({ name: 'Personal', createdFrom: 'manual', tabOrder: 0 }),
    id: 'work'
  }
  store.setState({ projectGroups: [local] })
  vi.stubGlobal('api', { projectGroups: { delete: async () => true } })
  try {
    const result = await store.getState().deleteProjectGroupWithContainedProjects('work', {
      hostId: 'runtime:remote',
      removeContainedProjects: false
    })
    expect(store.getState().projectGroups).toEqual([local])
    expect(result.status).toBe('missing-group')
  } finally {
    vi.unstubAllGlobals()
  }
})
