import { expect, it, vi } from 'vitest'
import { OrcaCloudRequestError } from '../orca-profiles/cloud-auth/profile-cloud-client'
import { readMemoryIndex } from './commander-memory-index'

it('looks up individual heads on a legacy service when only selected IDs are needed', async () => {
  const request = vi.fn(async (path: string) => {
    if (path.startsWith('/index?') || path === '/pages/absent?beforeVersion=1') {
      throw new OrcaCloudRequestError(404)
    }
    if (path !== '/pages/existing?beforeVersion=1') {
      throw new Error('Unexpected account-wide request')
    }
    const actor = { type: 'commander', id: 'orca-checkpoint' }
    return {
      page: {
        pageId: 'existing',
        projectId: 'repo',
        kind: 'note',
        title: 'Progress',
        body: 'Content',
        links: [],
        actor,
        createdBy: actor,
        deleted: true,
        version: 3,
        createdAt: '2026-11-01T00:00:00.000Z'
      }
    }
  })
  const result = await readMemoryIndex(request, {
    ids: ['absent', 'existing'],
    includeDeleted: true,
    includeProjects: false
  })
  expect(result.pages.map((page) => page.pageId)).toEqual(['existing'])
  expect(result.pages[0]).not.toHaveProperty('body')
  expect(result.projects).toEqual([])
  expect(request.mock.calls.map(([p]) => p)).toEqual([
    '/index?includeDeleted=true&includeProjects=false&id=absent&id=existing',
    '/pages/absent?beforeVersion=1',
    '/pages/existing?beforeVersion=1'
  ])
})

it('propagates a denied page read on a legacy host', async () => {
  const request = async (path: string): Promise<unknown> => {
    throw new OrcaCloudRequestError(path.startsWith('/index?') ? 404 : 403)
  }
  await expect(
    readMemoryIndex(request, { ids: ['denied'], includeProjects: false })
  ).rejects.toMatchObject({ statusCode: 403 })
})

it('keeps the ID filter when a strict older index rejects the project inventory flag', async () => {
  const request = vi.fn(async (path: string) => {
    if (path.includes('includeProjects')) {
      throw new OrcaCloudRequestError(400)
    }
    if (path !== '/index?id=absent') {
      throw new Error('Unexpected fallback')
    }
    return { projects: ['unrelated'], pages: [], next: null }
  })
  await expect(
    readMemoryIndex(request, { ids: ['absent'], includeProjects: false })
  ).resolves.toEqual({ projects: [], pages: [], next: null })
  expect(request.mock.calls).toEqual([
    ['/index?includeProjects=false&id=absent'],
    ['/index?id=absent']
  ])
})
