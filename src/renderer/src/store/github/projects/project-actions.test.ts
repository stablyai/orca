// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { projectRelationsTableFixture } from '../../../../../shared/github/projects/project-relations.test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { projectViewCacheKey } from '../cache/cache-identity'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('discards a late query failure when a field edit changes the matching rows', async () => {
  const table = projectRelationsTableFixture()
  const key = projectViewCacheKey('organization', 'acme', 1, 'view-1')
  const store = createTestStore()
  store.setState({ projectViewCache: { [key]: { requestId: 0, data: table, fetchedAt: 1 } } })
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  vi.stubGlobal('api', {
    ...window.api,
    gh: {
      ...window.api?.gh,
      updateProjectItemField: async () => ({ ok: true }),
      getProjectViewTable: async () => {
        started.resolve()
        await finish.promise
        return {
          ok: false,
          error: { type: 'too_large', message: 'Too many items' },
          totalCount: 501
        }
      }
    }
  })

  const { fetchProjectViewTable, updateProjectFieldValue } = store.getState()
  const read = fetchProjectViewTable(
    { kind: 'local' },
    {
      ownerType: 'organization',
      owner: 'acme',
      projectNumber: 1,
      viewId: 'view-1',
      queryOverride: 'points:2'
    }
  )
  await started.promise
  await updateProjectFieldValue(key, 'populated', 'points', { kind: 'number', number: 3 })
  finish.resolve()
  expect(await read).toMatchObject({ invalidated: true })
})
