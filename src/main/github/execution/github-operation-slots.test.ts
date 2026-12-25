import { expect, it, vi } from 'vitest'
import { getWorkItemByOwnerRepo } from '../client/fetch/get-work-item'
import { fetchWorkItemPreview } from '../client/fetch/work-item-preview'
import { acquire, release } from './github-operation-slots'

vi.mock('../repositories/github-repository-identity', () => ({
  withGitHubRepoExecution: (
    _path: string,
    _connection: unknown,
    _options: unknown,
    run: () => unknown
  ) => run()
}))
vi.mock('../repositories/github-work-item-link-repository', () => ({
  resolveGitHubWorkItemLinkRepository: () => ({ owner: 'acme', repo: 'app' })
}))
vi.mock('../client/fetch/work-item-preview', () => ({ fetchWorkItemPreview: vi.fn() }))

it('keeps previews behind earlier operations and frees the slot after a failed lookup', async () => {
  await Promise.all(Array.from({ length: 4 }, () => acquire()))
  const started: string[] = []
  const operation = async (name: string) => {
    await acquire()
    started.push(name)
    release()
  }
  vi.mocked(fetchWorkItemPreview).mockImplementationOnce(async () => {
    started.push('preview')
    throw new Error('offline')
  })
  const edit = operation('edit')
  const controller = new AbortController()
  const cancelled = acquire(controller.signal)
  const ready = operation('ready')
  const preview = getWorkItemByOwnerRepo(
    '/app',
    { owner: 'acme', repo: 'app' },
    1,
    'pr',
    null,
    {},
    { preview: true }
  )
  controller.abort()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  const later = operation('later')
  release()
  await Promise.all([edit, ready, preview, later])
  for (let held = 0; held < 3; held += 1) {
    release()
  }
  expect(started).toEqual(['edit', 'ready', 'preview', 'later'])
})
