import { describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from './bot-items-store'
import { deleteBotGroup } from './bot-group-membership'
import {
  detachSessionsContextBindings,
  detachSessionTabContextBindings,
  rebindSessionTabContextBindings
} from './bot-item-context-hooks'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { BotGroup } from '../../shared/bots/bot-group'

const BOT = { kind: 'bot' as const, botId: 'bot-1', chatId: 'bot-group-member-1' }

function makeGroup(): BotGroup {
  return {
    id: 'grp-1',
    name: 'Core',
    hostId: 'local',
    revision: 1,
    folder: 'grp-1',
    folderWorkspaceId: 'ws-grp-1',
    createdAt: 100,
    members: [
      { botId: 'bot-1', sessionId: 'bot-group-member-1' },
      { botId: 'bot-2', sessionId: 'bot-group-member-2' }
    ],
    replyMode: { kind: 'mentions' }
  }
}

function fakeRemote(store: BotItemsStore) {
  return {
    detachContextBindings: vi.fn(
      (filter: { tabId?: string; sessionId?: string; groupId?: string }) =>
        Promise.resolve(store.detachContextBindings(filter))
    ),
    rebindContextBindings: vi.fn((filter: { tabId?: string; sessionId?: string }) =>
      Promise.resolve(store.rebindContextBindings(filter))
    )
  }
}

describe('item_context_bindings external lifecycle hooks', () => {
  it('detaches group bindings on deleteBotGroup without closing items', async () => {
    const store = BotItemsStore.open(':memory:')
    const remote = fakeRemote(store)
    const { uid } = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'bot-group-member-1',
        source: { kind: 'chat', title: 'Core' },
        title: 'Group task',
        status: 'working',
        links: [],
        initialBinding: {
          groupId: 'grp-1',
          sessionId: 'bot-group-member-1',
          tabId: 'tab-grp-1',
          tabKind: 'group_room'
        }
      },
      BOT,
      1000
    )

    const group = makeGroup()
    const groups = {
      queues: new Map(),
      store: {
        get: vi.fn(() => group),
        deleteGroup: vi.fn()
      },
      changed: vi.fn(),
      runtime: {
        botItems: { store: vi.fn(() => remote) },
        deleteFolderWorkspace: vi.fn(async () => {})
      }
    } as unknown as BotGroupRuntime

    await deleteBotGroup(groups, 'grp-1')
    await Promise.resolve()

    expect(remote.detachContextBindings).toHaveBeenCalledWith({ groupId: 'grp-1' })
    expect(store.get(uid)?.status).toBe('working')
    expect(store.listContextBindings({ itemUid: uid }).every((b) => b.state === 'detached')).toBe(
      true
    )
    store.dispose()
  })

  it('detaches on tab/session close without closing items and rebinds only open items on reopen', async () => {
    const store = BotItemsStore.open(':memory:')
    const remote = fakeRemote(store)
    const runtime = { botItems: { store: () => remote } }

    const openUid = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'sess-tab',
        source: { kind: 'home', title: null },
        title: 'Open tab task',
        status: 'working',
        links: [],
        initialBinding: { sessionId: 'sess-tab', tabId: 'tab-1', tabKind: 'chat' }
      },
      BOT,
      1000
    ).uid

    const closedUid = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'sess-tab',
        source: { kind: 'home', title: null },
        title: 'Closed tab task',
        status: 'planned',
        links: [],
        initialBinding: { sessionId: 'sess-tab', tabId: 'tab-1', tabKind: 'chat' }
      },
      BOT,
      1000
    ).uid
    store.close(closedUid, 'done', 'done', BOT, undefined, 1100)

    detachSessionTabContextBindings(runtime, 'sess-tab', ['tab-1'])
    await Promise.resolve()

    expect(store.get(openUid)?.status).toBe('working')
    expect(
      store.listContextBindings({ itemUid: openUid }).every((b) => b.state === 'detached')
    ).toBe(true)
    expect(
      store.listContextBindings({ itemUid: closedUid }).every((b) => b.state === 'closed')
    ).toBe(true)

    rebindSessionTabContextBindings(runtime, 'sess-tab', 'tab-1')
    await Promise.resolve()

    expect(store.listContextBindings({ itemUid: openUid }).every((b) => b.state === 'active')).toBe(
      true
    )
    expect(
      store.listContextBindings({ itemUid: closedUid }).every((b) => b.state === 'closed')
    ).toBe(true)
    store.dispose()
  })

  it('detaches leaving member sessions and swallows store errors safely', async () => {
    const store = BotItemsStore.open(':memory:')
    const remote = fakeRemote(store)
    const { uid } = store.add(
      {
        ownerBotId: 'bot-2',
        chatId: 'bot-group-member-2',
        source: { kind: 'chat', title: 'Core' },
        title: 'Leaving bot task',
        status: 'planned',
        links: [],
        initialBinding: {
          groupId: 'grp-1',
          sessionId: 'bot-group-member-2',
          tabKind: 'group_room'
        }
      },
      { kind: 'bot', botId: 'bot-2', chatId: 'bot-group-member-2' },
      1000
    )

    detachSessionsContextBindings({ store: () => remote }, [{ sessionId: 'bot-group-member-2' }])
    await Promise.resolve()
    expect(store.listContextBindings({ itemUid: uid }).every((b) => b.state === 'detached')).toBe(
      true
    )

    // Throwing store never breaks callers
    expect(() =>
      detachSessionTabContextBindings(
        {
          botItems: {
            store: () => {
              throw new Error('DB closed')
            }
          }
        },
        'sess-x',
        ['tab-x']
      )
    ).not.toThrow()
    store.dispose()
  })
})
