import { describe, expect, it } from 'vitest'
import {
  BOTS_ITEM_PRIORITY_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import { CLI_CLIENT_CAPABILITIES } from '../../../../cli/runtime/connection/websocket-transport'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent, BotItemStatus } from '../../../../shared/bots/bot-items'
import { remoteRuntimeClientCapabilities } from '../../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { RpcContext } from '../core'
import {
  botItemCountsForClient,
  botItemEventsForClient,
  botItemsForClient,
  botItemStatusesForClient
} from './bots-items-waiting-compat'
import { writeResult } from './bots-items-write-support'
import type { BotItemWriter } from './bots-items-caller'

const older = { clientKind: 'mobile' as const, clientCapabilities: [] }
const current = {
  clientKind: 'mobile' as const,
  clientCapabilities: [BOTS_ITEM_WAITING_CAPABILITY]
}

describe('Waiting for a client that predates it', () => {
  const item = makeTestBotItem(4, { status: 'waiting', wait: { text: 'CI on #9', at: 1 } })
  const moved: BotItemEvent = {
    id: 'e5',
    kind: 'status',
    actor: { kind: 'orca', why: 'usage-limit' },
    data: { from: 'working', to: 'waiting', note: 'CI on #9' },
    at: 1
  }
  const counts = { working: 2, waiting: 3, needs_you: 1 }

  it('reads as In progress, so the row is kept, and as Waiting to one that reads it', () => {
    expect(botItemsForClient([item], older)[0]!.status).toBe('working')
    expect(botItemCountsForClient(counts, older)).toEqual({ working: 5, needs_you: 1 })
    expect(botItemEventsForClient([moved], older)[0]!.data).toMatchObject({ to: 'working' })
    expect(botItemStatusesForClient(['working'], older)).toEqual(['working', 'waiting'])
    expect(botItemsForClient([item], current)[0]!.status).toBe('waiting')
    expect(botItemCountsForClient(counts, current)).toEqual(counts)
    expect(botItemStatusesForClient(['working'], current)).toEqual(['working'])
  })

  it('is read by this desktop, the paired desktop and the phone', () => {
    const desktop = {
      clientKind: 'runtime' as const,
      clientCapabilities: [...DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES]
    }
    expect(botItemsForClient([item], desktop)[0]!.status).toBe('waiting')
    expect(botItemEventsForClient([moved], desktop)[0]!.data).toMatchObject({ to: 'waiting' })
    expect(remoteRuntimeClientCapabilities()).toContain(BOTS_ITEM_WAITING_CAPABILITY)
  })

  it('reads as In progress in what a write answers an older client', async () => {
    const store = BotItemsStore.open(':memory:')
    const actor = { kind: 'bot' as const, botId: 'bot', chatId: 'home' }
    const { uid } = store.add(
      {
        ownerBotId: 'bot',
        chatId: 'home',
        source: { kind: 'home', title: null },
        title: 'Ship it',
        status: 'working',
        links: []
      },
      actor
    )
    store.set(uid, { status: 'waiting', note: 'CI on #9' }, actor)
    const runtime = {
      botItems: {
        store: () => ({ get: async (id: string) => store.get(id) }),
        changed: () => {},
        numbers: { saw: () => {} },
        views: async (records: readonly { status: BotItemStatus }[]) =>
          records.map((record) => makeTestBotItem(1, { status: record.status })),
        sendOwedMail: async () => {}
      }
    }
    const answer = (context: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>) =>
      writeResult(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a write with no event reads only these botItems calls.
        { ...context, runtime: runtime as unknown as RpcContext['runtime'] },
        { uid, eventId: null },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer is read only for a write's event.
        {} as BotItemWriter
      )
    expect((await answer(older)).item.status).toBe('working')
    expect((await answer(current)).item.status).toBe('waiting')
    store.dispose()
  })
})

describe('a wait_ended event for a client that predates it', () => {
  const ended: BotItemEvent = {
    id: 'e6',
    kind: 'wait_ended',
    actor: { kind: 'orca', why: 'wait' },
    data: { id: 'a1', name: 'PR o/r#1', ending: { kind: 'cancelled', at: 1 } },
    at: 1
  }

  it('is left out for an older client, which would draw it blank, and kept for this build’s', () => {
    expect(botItemEventsForClient([ended], older)).toEqual([])
    const desktop = {
      clientKind: 'runtime' as const,
      clientCapabilities: [...DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES]
    }
    const phone = {
      clientKind: 'mobile' as const,
      clientCapabilities: remoteRuntimeClientCapabilities()
    }
    expect(botItemEventsForClient([ended], desktop)).toEqual([ended])
    expect(botItemEventsForClient([ended], phone)).toEqual([ended])
  })
})

describe('a priority edit event for a client that predates it', () => {
  const priorityOnly: BotItemEvent = {
    id: 'e7',
    kind: 'edited',
    actor: { kind: 'owner' },
    data: { fields: { priority: { from: null, to: 'urgent' } } },
    at: 1
  }
  const mixedEdit: BotItemEvent = {
    id: 'e8',
    kind: 'edited',
    actor: { kind: 'bot', botId: 'bot', chatId: 'home' },
    data: {
      fields: {
        title: { from: 'Old', to: 'New' },
        priority: { from: 'low', to: 'high' }
      }
    },
    at: 2
  }

  it('omits priority-only edits and strips priority from mixed edits for older clients, while keeping them for current clients', () => {
    expect(botItemEventsForClient([priorityOnly, mixedEdit], older)).toEqual([
      {
        ...mixedEdit,
        data: { fields: { title: { from: 'Old', to: 'New' } } }
      }
    ])
    const desktop = {
      clientKind: 'runtime' as const,
      clientCapabilities: [...DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES]
    }
    const phone = {
      clientKind: 'mobile' as const,
      clientCapabilities: remoteRuntimeClientCapabilities()
    }
    const cli = {
      clientKind: 'runtime' as const,
      clientCapabilities: [...CLI_CLIENT_CAPABILITIES]
    }
    expect(botItemEventsForClient([priorityOnly, mixedEdit], desktop)).toEqual([
      priorityOnly,
      mixedEdit
    ])
    expect(botItemEventsForClient([priorityOnly, mixedEdit], phone)).toEqual([
      priorityOnly,
      mixedEdit
    ])
    expect(botItemEventsForClient([priorityOnly, mixedEdit], cli)).toEqual([
      priorityOnly,
      mixedEdit
    ])
    expect(remoteRuntimeClientCapabilities()).toContain(BOTS_ITEM_PRIORITY_CAPABILITY)
  })
})
