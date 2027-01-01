import { afterEach, expect, it } from 'vitest'
import { invalidateLarkDirectory, listLarkCandidatePeople } from './lark-people-directory'

const APP_ID = 'cli_a1b2c3d4e5f60099'

afterEach(() => {
  invalidateLarkDirectory(APP_ID)
})

// Guards #81046: while a later group page failed, every query read all 20 member lists again.
it('reads each member list once a minute while a later page of groups keeps failing', async () => {
  let requests = 0
  const client = {
    listChats: async ({ pageToken }: { pageToken?: string } = {}) => {
      requests += 1
      if (pageToken) {
        throw new Error('temporary 503')
      }
      const items = Array.from({ length: 100 }, (_, i) => ({
        chatId: `oc_${i}`,
        name: `Group ${i}`
      }))
      return { items, hasMore: true, pageToken: 'p2' }
    },
    authedGet: async (path: string) => {
      if (path.endsWith('/scopes')) {
        return { data: { scopes: [] } }
      }
      requests += 1
      return { data: { users: [{ member_id: 'ou_ada', name: 'Ada' }], has_more: false } }
    },
    authedPost: async () => {
      throw new Error('only sent once the app may search the company')
    },
    listChatMembers: async () => {
      throw new Error('only read when bots may not be listed')
    }
  }
  const host = { stateStore: { listSeenPeople: () => [] }, getRestClient: () => client }

  const perQuery: number[] = []
  for (const now of [1_000, 1_250, 1_500, 60_999, 61_000, 61_250]) {
    requests = 0
    const found = await listLarkCandidatePeople(host, APP_ID, [], '', now)
    expect(found).toMatchObject({ people: [{ openId: 'ou_ada', name: 'Ada' }], complete: false })
    expect(found.groups).toHaveLength(100)
    perQuery.push(requests)
  }
  expect(perQuery).toEqual([22, 2, 2, 2, 22, 2])
})
