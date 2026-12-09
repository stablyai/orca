import { expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ entries: new Array<ReturnType<typeof entry>>() }))
vi.mock('../accounts/linear-account-client', () => ({
  getClients: async () => state.entries,
  isAuthError: () => false
}))

import { listCustomViews } from './linear-custom-view-queries'

const entry = (id: string, organizationUrlKey?: string) => ({
  workspace: { id, organizationName: id, organizationUrlKey },
  client: {
    client: {
      rawRequest: async () => ({
        data: {
          customViews: {
            nodes: [
              { id: `view-${id}`, name: 'Blockers', modelName: 'Issue', slugId: 'b2d9e46c90d1' }
            ],
            pageInfo: { hasNextPage: false }
          }
        }
      })
    }
  }
})

it('exposes slugId and builds the view URL only when the workspace has an organization key', async () => {
  state.entries = [entry('keyed', 'acme'), entry('legacy')]
  const result = await listCustomViews('issue', 20, 'all')
  expect(result.items).toEqual([
    expect.objectContaining({
      id: 'view-keyed',
      slugId: 'b2d9e46c90d1',
      url: 'https://linear.app/acme/view/b2d9e46c90d1'
    }),
    expect.objectContaining({ id: 'view-legacy', slugId: 'b2d9e46c90d1', url: undefined })
  ])
})
