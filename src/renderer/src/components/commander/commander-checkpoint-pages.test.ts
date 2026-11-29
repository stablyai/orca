import { expect, it, vi } from 'vitest'
import type {
  CommanderMemoryApi,
  CommanderMemorySummary
} from '../../../../shared/commander/memory-contract'
import { findCheckpointPages, readCheckpointPage } from './commander-checkpoint-pages'

const account = { profileId: 'desktop', userId: 'alice', activeOrgId: null }
const actor = { type: 'commander' as const, id: 'orca-checkpoint' }

function summary(pageId: string): CommanderMemorySummary {
  return {
    pageId,
    projectId: 'app',
    kind: 'note',
    title: 'Progress',
    actor,
    createdBy: actor,
    deleted: false,
    version: 5,
    createdAt: '2026-11-01T00:00:00.000Z'
  }
}

it('batches only changed IDs and fetches the current body only for an editable checkpoint', async () => {
  const projects = Array.from({ length: 51 }, (_, n) => `project-${n}`)
  const index = vi
    .fn<CommanderMemoryApi['index']>()
    .mockImplementation(async (_account, query) => ({
      pages:
        query.ids!.length === 50
          ? [
              summary(query.ids![0]!),
              { ...summary(query.ids![1]!), deleted: true },
              { ...summary(query.ids![2]!), actor: { type: 'human', id: 'alice' } }
            ]
          : [],
      next: null,
      projects: []
    }))
  const get = vi.fn<CommanderMemoryApi['get']>().mockImplementation(async (_account, pageId) => ({
    page: { ...summary(pageId), body: 'Current progress', links: [], version: 6 },
    history: []
  }))
  const api = { index, get }
  const pages = await findCheckpointPages(api, account, 'device', projects)
  expect(index.mock.calls.map(([, q]) => q.ids?.length)).toEqual([50, 1])
  expect(
    index.mock.calls.every(
      ([owner, q]) => owner === account && q.includeDeleted && q.includeProjects === false
    )
  ).toBe(true)
  expect(pages.size).toBe(51)
  const current = pages.get('project-0')!
  await expect(readCheckpointPage(api, account, current)).resolves.toMatchObject({ version: 6 })
  for (const project of ['project-1', 'project-2']) {
    await expect(readCheckpointPage(api, account, pages.get(project)!)).resolves.toBe('protected')
  }
  await expect(readCheckpointPage(api, account, pages.get('project-50')!)).resolves.toBeNull()
  expect(get.mock.calls).toEqual([[account, current.pageId, 1]])

  get.mockResolvedValueOnce({
    page: { ...summary(current.pageId), body: '', links: [], deleted: true },
    history: []
  })
  await expect(readCheckpointPage(api, account, current)).resolves.toBe('protected')
})
