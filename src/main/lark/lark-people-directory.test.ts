import { afterEach, describe, expect, it } from 'vitest'
import { invalidateLarkDirectory, listLarkCandidatePeople } from './lark-people-directory'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_a1b2c3d4e5f60099'

function makeHost(client: {
  listChats: (opts?: { pageSize?: number; pageToken?: string }) => Promise<{
    items: { chatId: string; name: string }[]
    hasMore: boolean
    pageToken?: string
  }>
  listChatMembers: (
    chatId: string,
    opts?: { pageSize?: number }
  ) => Promise<{ items: { openId: string; name: string }[]; hasMore: boolean }>
}) {
  const store = new LarkStateStore(':memory:')
  const host = {
    stateStore: store,
    getRestClient: (id: string) => (id === APP_ID ? client : null)
  }
  return { host, store }
}

describe('listLarkCandidatePeople', () => {
  afterEach(() => {
    invalidateLarkDirectory(APP_ID)
  })

  it('marks complete=false when more than 20 chats exist', async () => {
    const chats = Array.from({ length: 21 }, (_, i) => ({
      chatId: `oc_${i}`,
      name: `Group ${i}`
    }))
    const { host, store } = makeHost({
      listChats: async () => ({ items: chats, hasMore: false }),
      listChatMembers: async () => ({ items: [{ openId: 'ou_1', name: 'Ada' }], hasMore: false })
    })
    try {
      const res = await listLarkCandidatePeople(host, APP_ID, '', 1_000)
      expect(res.groups).toHaveLength(21)
      expect(res.complete).toBe(false)
    } finally {
      store.close()
    }
  })

  it('marks complete=false when any chat member call fails while still returning groups', async () => {
    const { host, store } = makeHost({
      listChats: async () => ({
        items: [
          { chatId: 'oc_ok', name: 'Product Eng' },
          { chatId: 'oc_fail', name: 'Release Ops' }
        ],
        hasMore: false
      }),
      listChatMembers: async (chatId) => {
        if (chatId === 'oc_fail') {
          throw new Error('forbidden')
        }
        return { items: [{ openId: 'ou_daniel', name: 'Daniel Cho' }], hasMore: false }
      }
    })
    try {
      const res = await listLarkCandidatePeople(host, APP_ID, '', 1_000)
      expect(res.groups).toEqual([
        { chatId: 'oc_ok', name: 'Product Eng' },
        { chatId: 'oc_fail', name: 'Release Ops' }
      ])
      expect(res.people).toEqual([{ openId: 'ou_daniel', name: 'Daniel Cho' }])
      expect(res.complete).toBe(false)
    } finally {
      store.close()
    }
  })

  it('does not cache a load with failed member requests and retries on the next query', async () => {
    let shouldFail = true
    let listChatsCalls = 0
    const { host, store } = makeHost({
      listChats: async () => {
        listChatsCalls += 1
        return {
          items: [
            { chatId: 'oc_ok', name: 'Product Eng' },
            { chatId: 'oc_flaky', name: 'Release Ops' }
          ],
          hasMore: false
        }
      },
      listChatMembers: async (chatId) => {
        if (chatId === 'oc_flaky' && shouldFail) {
          throw new Error('temporary 503')
        }
        return chatId === 'oc_flaky'
          ? { items: [{ openId: 'ou_nora', name: 'Nora Reyes' }], hasMore: false }
          : { items: [{ openId: 'ou_daniel', name: 'Daniel Cho' }], hasMore: false }
      }
    })
    try {
      const first = await listLarkCandidatePeople(host, APP_ID, '', 1_000)
      expect(first.groups).toHaveLength(2)
      expect(first.people).toEqual([{ openId: 'ou_daniel', name: 'Daniel Cho' }])
      expect(first.complete).toBe(false)
      expect(listChatsCalls).toBe(1)

      shouldFail = false
      const retried = await listLarkCandidatePeople(host, APP_ID, 'nora', 2_000)
      expect(retried.people).toEqual([{ openId: 'ou_nora', name: 'Nora Reyes' }])
      expect(retried.complete).toBe(true)
      expect(listChatsCalls).toBe(2)

      // Once all member requests succeed, the result is cached within the TTL window.
      const cached = await listLarkCandidatePeople(host, APP_ID, 'daniel', 3_000)
      expect(cached.people).toEqual([{ openId: 'ou_daniel', name: 'Daniel Cho' }])
      expect(listChatsCalls).toBe(2)
    } finally {
      store.close()
    }
  })
})
