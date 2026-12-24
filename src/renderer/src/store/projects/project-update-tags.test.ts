import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../../shared/project/project-types'
import { createTestStore } from '../testing/app-store-test-fixture'
import { projectReturnedRequestedTags } from './project-update'

const base: Project = {
  id: 'project-thesis',
  displayName: 'Thesis',
  badgeColor: '#000',
  sourceRepoIds: [],
  createdAt: 1,
  updatedAt: 1
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('projectReturnedRequestedTags', () => {
  it('rejects a host that omits or ignores the requested tags', () => {
    expect(projectReturnedRequestedTags(base, ['research'])).toBe(false)
    expect(projectReturnedRequestedTags({ tags: [] }, ['research'])).toBe(false)
    expect(projectReturnedRequestedTags({ tags: ['research'] }, [])).toBe(false)
  })

  it('accepts a host that saved the normalized requested tags', () => {
    expect(projectReturnedRequestedTags({ tags: ['research'] }, [' Research '])).toBe(true)
    expect(projectReturnedRequestedTags({ tags: [] }, [])).toBe(true)
  })
})

describe('updateProject tag writes', () => {
  it('reports failure when an older local host returns the project without the tags', async () => {
    const update = vi.fn().mockResolvedValue({ ...base })
    vi.stubGlobal('window', { api: { projects: { update } } })
    const store = createTestStore()
    store.setState({ projects: [base] })
    await expect(
      store.getState().updateProject(base.id, { tags: ['research'] }, 'local')
    ).resolves.toBe(false)
    expect(store.getState().projects[0]?.tags).toBeUndefined()
  })

  it('reports success when the host returns the saved tags', async () => {
    const update = vi.fn().mockResolvedValue({ ...base, tags: ['research'] })
    vi.stubGlobal('window', { api: { projects: { update } } })
    const store = createTestStore()
    store.setState({ projects: [base] })
    await expect(
      store.getState().updateProject(base.id, { tags: ['research'] }, 'local')
    ).resolves.toBe(true)
    expect(store.getState().projects[0]?.tags).toEqual(['research'])
  })
})
