import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { larkPeopleFound } from '../../shared/bots/access/bot-people-found'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_LARK_METHODS } from '../runtime/rpc/methods/bots-lark'
import { larkChatActions } from './lark-actions'
import { LarkApiError } from './lark-http-transport'
import {
  invalidateLarkDirectory,
  listLarkCandidatePeople,
  listLarkDirectory
} from './lark-people-directory'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_a1b2c3d4e5f60099'
const OWN_APPS = [{ appId: APP_ID }, { appId: 'cli_scouts_second_app' }]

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
  authedGet?: (path: string) => Promise<Record<string, unknown>>
}) {
  const refuseBots = async () => {
    throw new LarkApiError({ httpStatus: 403, code: 99991672, apiMessage: 'denied', path: '' })
  }
  const store = new LarkStateStore(':memory:')
  const host = {
    stateStore: store,
    getRestClient: (id: string) => (id === APP_ID ? { authedGet: refuseBots, ...client } : null)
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
      const res = await listLarkCandidatePeople(host, APP_ID, OWN_APPS, '', 1_000)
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
      const res = await listLarkCandidatePeople(host, APP_ID, OWN_APPS, '', 1_000)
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
      const first = await listLarkCandidatePeople(host, APP_ID, OWN_APPS, '', 1_000)
      expect(first.groups).toHaveLength(2)
      expect(first.people).toEqual([{ openId: 'ou_daniel', name: 'Daniel Cho' }])
      expect(first.complete).toBe(false)
      expect(listChatsCalls).toBe(1)

      shouldFail = false
      const retried = await listLarkCandidatePeople(host, APP_ID, OWN_APPS, 'nora', 2_000)
      expect(retried.people).toEqual([{ openId: 'ou_nora', name: 'Nora Reyes' }])
      expect(retried.complete).toBe(true)
      expect(listChatsCalls).toBe(2)

      // Once all member requests succeed, the result is cached within the TTL window.
      const cached = await listLarkCandidatePeople(host, APP_ID, OWN_APPS, 'daniel', 3_000)
      expect(cached.people).toEqual([{ openId: 'ou_daniel', name: 'Daniel Cho' }])
      expect(listChatsCalls).toBe(2)
    } finally {
      store.close()
    }
  })

  it('keeps the groups and people already read when a later chat page fails, and retries', async () => {
    let secondPageFails = true
    let memberCalls = 0
    const { host, store } = makeHost({
      listChats: async ({ pageToken } = {}) => {
        if (!pageToken) {
          return { items: [{ chatId: 'oc_1', name: 'Ops' }], hasMore: true, pageToken: 'p2' }
        }
        if (secondPageFails) {
          throw new Error('temporary 503')
        }
        return { items: [{ chatId: 'oc_2', name: 'Launch' }], hasMore: false }
      },
      listChatMembers: async (chatId) => {
        memberCalls += 1
        return { items: [{ openId: `ou_${chatId}`, name: `In ${chatId}` }], hasMore: false }
      }
    })
    try {
      expect(await listLarkDirectory(host, APP_ID, OWN_APPS, '', 1_000)).toEqual({
        people: [{ openId: 'ou_oc_1', name: 'In oc_1' }],
        groups: [{ chatId: 'oc_1', name: 'Ops' }],
        groupsComplete: false,
        groupsCutShort: true,
        complete: false
      })
      expect(memberCalls).toBe(1)

      secondPageFails = false
      expect(await listLarkDirectory(host, APP_ID, OWN_APPS, '', 1_001)).toEqual({
        people: [
          { openId: 'ou_oc_1', name: 'In oc_1' },
          { openId: 'ou_oc_2', name: 'In oc_2' }
        ],
        groups: [
          { chatId: 'oc_1', name: 'Ops' },
          { chatId: 'oc_2', name: 'Launch' }
        ],
        groupsComplete: true,
        groupsCutShort: false,
        complete: true
      })
    } finally {
      store.close()
    }
  })

  // `orca lark post "@Ada"` messages the only Ada in this result, so a missed second one is a wrong recipient.
  it.each(['member list', 'chat page'])(
    'lists a namesake who joined after a %s failed, once all the groups load',
    async (failing) => {
      let down = true
      const inOps = [{ openId: 'ou_ada', name: 'Ada' }]
      const { host, store } = makeHost({
        listChats: async ({ pageToken } = {}) => {
          if (!pageToken) {
            return { items: [{ chatId: 'oc_ops', name: 'Ops' }], hasMore: true, pageToken: 'p2' }
          }
          if (down && failing === 'chat page') {
            throw new Error('temporary 503')
          }
          return { items: [{ chatId: 'oc_launch', name: 'Launch' }], hasMore: false }
        },
        listChatMembers: async (chatId) => {
          if (down && chatId === 'oc_launch') {
            throw new Error('temporary 503')
          }
          return { items: chatId === 'oc_ops' ? [...inOps] : [], hasMore: false }
        }
      })
      try {
        const partial = await listLarkDirectory(host, APP_ID, OWN_APPS, 'ada', 1_000)
        expect(partial.people).toEqual([{ openId: 'ou_ada', name: 'Ada' }])

        inOps.push({ openId: 'ou_ada_second', name: 'Ada' })
        down = false
        const retried = await listLarkDirectory(host, APP_ID, OWN_APPS, 'ada', 1_250)
        expect(retried.people).toEqual([
          { openId: 'ou_ada', name: 'Ada' },
          { openId: 'ou_ada_second', name: 'Ada' }
        ])
      } finally {
        store.close()
      }
    }
  )

  it('offers other bots in a chat, marked as such, and never the bot’s own apps', async () => {
    const { host, store } = makeHost({
      listChats: async () => ({ items: [{ chatId: 'oc_ok', name: 'Ops' }], hasMore: false }),
      listChatMembers: async () => ({ items: [], hasMore: false }),
      authedGet: async () => ({
        data: {
          users: [{ member_id: 'ou_daniel', name: 'Daniel Cho' }],
          bots: [
            { member_id: 'ou_self', name: 'Scout', app_id: APP_ID },
            { member_id: 'ou_second', name: 'Scout EU', app_id: 'cli_scouts_second_app' },
            { member_id: 'ou_pip', name: 'Pip', app_id: 'cli_pip' }
          ]
        }
      })
    })
    try {
      expect((await listLarkCandidatePeople(host, APP_ID, OWN_APPS, '', 1_000)).people).toEqual([
        { openId: 'ou_daniel', name: 'Daniel Cho' },
        { openId: 'ou_pip', name: 'Pip', app: true }
      ])
      const unlinked = await listLarkCandidatePeople(host, APP_ID, [], '', 1_000)
      expect(unlinked.people.map((person) => person.openId)).not.toContain('ou_self')
    } finally {
      store.close()
    }
  })

  it('knows the bot’s own apps from its links in the picker and in find narrowed by --workspace', async () => {
    const { host, store } = makeHost({
      listChats: async () => ({ items: [{ chatId: 'oc_ok', name: 'Ops' }], hasMore: false }),
      listChatMembers: async () => ({ items: [], hasMore: false }),
      authedGet: async () => ({
        data: {
          users: [{ member_id: 'ou_daniel', name: 'Daniel Cho' }],
          bots: [
            { member_id: 'ou_second', name: 'Scout EU', app_id: 'cli_scouts_second_app' },
            { member_id: 'ou_pip', name: 'Pip', app_id: 'cli_pip' }
          ]
        }
      })
    })
    const messagePass = vi.spyOn(store, 'getLastInboundMessageAt')
    const listAppStates = vi.fn(async () => {
      throw new Error('saved apps unreadable')
    })
    const links = (apps: { appId: string }[]) => apps.map((app) => ({ ...app, region: 'lark' }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the Bot fields people search reads.
    const bots = [
      { id: 'bot-pip', name: 'Pip', larkApps: links([{ appId: 'cli_pip' }]) },
      { id: 'bot-scout', name: 'Scout', larkApps: links(OWN_APPS) }
    ] as unknown as Bot[]
    const runtime = { larkHost: { ...host, listAppStates }, bots: { list: () => bots } }
    try {
      const people = BOT_LARK_METHODS.find((method) => method.name === 'bots.lark.people')!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch by name with the runtime fields people search reads.
      const handler = people.handler as (params: unknown, ctx: RpcContext) => Promise<unknown>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      const rpcContext = { runtime } as unknown as RpcContext
      expect(await handler({ appId: APP_ID, query: '' }, rpcContext)).toEqual({
        ok: true,
        value: {
          people: [
            { openId: 'ou_daniel', name: 'Daniel Cho' },
            { openId: 'ou_pip', name: 'Pip', app: true }
          ],
          groups: [{ chatId: 'oc_ok', name: 'Ops' }],
          complete: true
        }
      })

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      const context = { bot: bots[1], runtime, wakingTarget: null } as unknown as LocalActionContext
      const args = { workspace: `lark:${APP_ID}:workspace` }
      expect(await larkChatActions.act({ verb: 'find', ref: '@', args }, context)).toMatchObject({
        ok: true,
        result: {
          matches: [{ ref: `lark:${APP_ID}:user:ou_daniel` }, { ref: `lark:${APP_ID}:user:ou_pip` }]
        }
      })
      const post = { verb: 'post' as const, ref: '@Scout EU', args: { ...args, text: 'hello' } }
      expect(await larkChatActions.act(post, context)).toMatchObject({
        ok: false,
        refusal: 'not_found'
      })
      expect(listAppStates).not.toHaveBeenCalled()
      expect(messagePass).not.toHaveBeenCalled()
    } finally {
      store.close()
    }
  })

  it('tells groups with the same name apart by Chat ID, even when the query finds only one', async () => {
    const first = 'oc_aaaaaaaaaaaaaaaaaaaaaaaaaa111111'
    const second = 'oc_aaaaaaaaaaaaaaaaaaaaaaaaaa222222'
    const { host, store } = makeHost({
      listChats: async () => ({
        items: [
          { chatId: first, name: 'Launch' },
          { chatId: second, name: 'Launch ' },
          { chatId: 'oc_ops', name: 'Ops' }
        ],
        hasMore: false
      }),
      listChatMembers: async () => ({ items: [], hasMore: false })
    })
    const namesFor = async (query: string) =>
      larkPeopleFound(
        await listLarkCandidatePeople(host, APP_ID, OWN_APPS, query, 1_000)
      ).members.map(({ id, name }) => [id, name])
    try {
      expect(await namesFor('')).toEqual([
        [first, 'Launch (oc_…111111)'],
        [second, 'Launch (oc_…222222)'],
        ['oc_ops', 'Ops']
      ])
      expect(await namesFor(second)).toEqual([[second, 'Launch (oc_…222222)']])
    } finally {
      store.close()
    }
  })
})
