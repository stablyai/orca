import { describe, expect, it } from 'vitest'
import { trackDispatchLinks } from './bot-item-dispatch-link-refs'
import { BOT_ITEMS_OPS, type BotItemsCallWrap, type BotItemsRemote } from './bot-items-ops'

function makeTracked(handlers: Partial<Record<string, (...args: unknown[]) => unknown>>) {
  return trackDispatchLinks((around: BotItemsCallWrap) => {
    const entries = BOT_ITEMS_OPS.map((op) => [
      op,
      (...args: unknown[]) =>
        around(op, async () => (handlers[op] ? handlers[op]!(...args) : undefined), args)
    ])
    return Object.fromEntries(entries) as unknown as BotItemsRemote
  })
}

describe('trackDispatchLinks', () => {
  it('retains existing refs across link-neutral writes and tracks newly linked dispatches', async () => {
    const tracked = makeTracked({ linkedDispatchRefs: () => ['d-existing', 'd-closed'] })

    expect([...(await tracked.linkedDispatches())]).toEqual(['d-existing', 'd-closed'])

    await tracked.remote.comment('item-1', 'hello', { kind: 'bot', botId: 'b1', chatId: 'c1' })
    await tracked.remote.close('item-1', 'done', undefined, {
      kind: 'bot',
      botId: 'b1',
      chatId: 'c1'
    })
    await tracked.remote.ownerSnooze(
      { items: [{ uid: 'item-1', othersLastEventId: 1 }], until: 1234 },
      { kind: 'owner' }
    )
    expect((await tracked.linkedDispatches()).has('d-closed')).toBe(true)

    await tracked.remote.linkStartedWorker('item-1', 'd-started', { botId: 'b1', chatId: 'c1' })
    await tracked.remote.link(
      'item-1',
      [
        { kind: 'pr', ref: 'org/repo#1' },
        { kind: 'dispatch', ref: 'd-linked' }
      ],
      { kind: 'bot', botId: 'b1', chatId: 'c1' }
    )
    await tracked.remote.add(
      {
        ownerBotId: 'b1',
        chatId: 'c1',
        source: { kind: 'chat', title: null },
        title: 't',
        status: 'working',
        links: [{ kind: 'dispatch', ref: 'd-added' }]
      },
      { kind: 'bot', botId: 'b1', chatId: 'c1' }
    )

    const afterLinks = await tracked.linkedDispatches()
    expect(afterLinks.has('d-existing')).toBe(true)
    expect(afterLinks.has('d-closed')).toBe(true)
    expect(afterLinks.has('d-started')).toBe(true)
    expect(afterLinks.has('d-linked')).toBe(true)
    expect(afterLinks.has('d-added')).toBe(true)
  })

  it('merges dispatch refs added while initial linkedDispatchRefs load is in flight', async () => {
    let releaseLoad!: () => void
    const loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve
    })
    const tracked = makeTracked({
      linkedDispatchRefs: async () => {
        await loadGate
        return ['d-initial']
      }
    })

    const loadPromise = tracked.linkedDispatches()
    await tracked.remote.linkStartedWorker('item-2', 'd-concurrent', { botId: 'b1', chatId: 'c1' })
    releaseLoad()

    const refs = await loadPromise
    expect(refs.has('d-initial')).toBe(true)
    expect(refs.has('d-concurrent')).toBe(true)
  })
})
