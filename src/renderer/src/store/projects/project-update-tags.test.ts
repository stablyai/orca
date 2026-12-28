import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../../shared/project/project-types'
import { createTestStore } from '../testing/app-store-test-fixture'
import { projectReturnedRequestedTags } from './project-update'

const callRuntimeRpc = vi.hoisted(() => vi.fn())
vi.mock('../../runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc
}))
const warning = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { warning } }))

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
  vi.clearAllMocks()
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

  it.each([
    { name: 'saves the tags', returned: { ...base, tags: ['research'] }, warnings: 0 },
    { name: 'ignores the tags', returned: base, warnings: 1 }
  ])('sends the tags to a paired host that $name', async ({ returned, warnings }) => {
    const update = vi.fn().mockResolvedValue({ ...base, tags: ['research'] })
    vi.stubGlobal('window', { api: { projects: { update } } })
    callRuntimeRpc.mockResolvedValue({ project: returned })
    const store = createTestStore()
    const setup = {
      projectId: base.id,
      repoId: 'repo-1',
      path: '/thesis',
      displayName: 'Thesis',
      setupState: 'ready' as const,
      setupMethod: 'imported-existing-folder' as const,
      createdAt: 1,
      updatedAt: 1
    }
    store.setState({
      projects: [base],
      projectHostSetups: [
        { ...setup, id: 'setup-local', hostId: 'local' },
        { ...setup, id: 'setup-paired', hostId: 'runtime:paired' }
      ]
    })
    await expect(
      store.getState().updateProject(base.id, { tags: ['research'] }, 'local')
    ).resolves.toBe(true)
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'environment' }),
      'project.update',
      { projectId: base.id, updates: { tags: ['research'] } },
      expect.anything()
    )
    expect(warning).toHaveBeenCalledTimes(warnings)
  })
})
