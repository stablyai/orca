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

const look = (options: { preview: true; speculative?: boolean }) =>
  getWorkItemByOwnerRepo('/app', { owner: 'acme', repo: 'app' }, 1, 'pr', null, {}, options)

it('keeps cards and actions in arrival order ahead of queued refreshes', async () => {
  await Promise.all(Array.from({ length: 4 }, () => acquire()))
  const started: string[] = []
  const operation = async (name: string, kind?: 'refresh') => {
    await acquire(undefined, kind)
    started.push(name)
    release()
  }
  vi.mocked(fetchWorkItemPreview).mockImplementationOnce(async () => {
    started.push('card')
    throw new Error('offline')
  })
  const queued = [operation('refresh 1', 'refresh'), operation('edit')]
  const controller = new AbortController()
  const cancelled = acquire(controller.signal)
  queued.push(operation('ready'), operation('refresh 2', 'refresh'))
  const card = look({ preview: true })
  controller.abort()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  queued.push(operation('tasks'), operation('later edit'))
  release()
  await Promise.all([...queued, card])
  for (let held = 0; held < 3; held += 1) {
    release()
  }
  expect(started).toEqual([
    'edit',
    'ready',
    'card',
    'tasks',
    'later edit',
    'refresh 1',
    'refresh 2'
  ])
})

it('drops a lookup for an unopened card rather than take the last slot or queue', async () => {
  vi.mocked(fetchWorkItemPreview).mockClear()
  await Promise.all(Array.from({ length: 3 }, () => acquire()))
  await expect(look({ preview: true, speculative: true })).resolves.toBeNull()
  expect(fetchWorkItemPreview).not.toHaveBeenCalled()
  release()
  await look({ preview: true, speculative: true })
  expect(fetchWorkItemPreview).toHaveBeenCalledOnce()
  release()
  release()
})
