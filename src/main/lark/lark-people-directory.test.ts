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
})
