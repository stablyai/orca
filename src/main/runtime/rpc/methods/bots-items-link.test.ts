import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { REPEATED_FLAG_SEPARATOR } from '../../../../cli/arguments/args'
import { BOT_ITEM_HANDLERS } from '../../../../cli/bots/bot-items'
import type { HandlerContext } from '../../../../cli/dispatch/dispatch'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { BOT_ITEMS_WRITE_METHODS } from './bots-items-write-methods'
import type * as WriteSupport from './bots-items-write-support'
import type * as DispatchFacts from '../../../bots/bot-item-dispatch-facts'

const HELPER = { kind: 'bot', botId: 'helper', chatId: 'helper-chat' } as const
const OWNER = { kind: 'bot', botId: 'owner', chatId: 'owner-chat' } as const

vi.mock('./bots-items-write-support', async (actual) => ({
  ...(await actual<typeof WriteSupport>()),
  writerOf: () => ({ bot: { id: HELPER.botId }, actor: HELPER }),
  writeResult: async (_runtime: unknown, outcome: unknown) => outcome
}))
vi.mock('../../../bots/bot-item-dispatch-facts', async (actual) => ({
  ...(await actual<typeof DispatchFacts>()),
  dispatchStarterBotId: (_db: unknown, id: string) =>
    id === 'ctx_helper' ? HELPER.botId : OWNER.botId
}))

describe('bots.items.link from another agent', () => {
  function setup() {
    const store = BotItemsStore.open(':memory:')
    const { uid } = store.add(
      {
        ownerBotId: OWNER.botId,
        chatId: OWNER.chatId,
        source: { kind: 'home', title: null },
        title: 'Ship it',
        status: 'working',
        links: [{ kind: 'dispatch', ref: 'ctx_owner' }]
      },
      OWNER
    )
    const remote = {
      byNumber: async (n: number) => store.byNumber(n),
      get: async (id: string) => store.get(id),
      links: async (id: string) => store.links(id),
      link: async (...args: Parameters<BotItemsStore['link']>) => store.link(...args)
    }
    const link = BOT_ITEMS_WRITE_METHODS.find((method) => method.name === 'bots.items.link')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime fields.
    const context = {
      runtime: {
        botItems: { store: () => remote },
        getOrchestrationDb: () => ({ getDispatchContextById: () => undefined }),
        bots: { list: () => [] }
      }
    } as unknown as Parameters<typeof link.handler>[1]
    const call = (refs: string[], check?: boolean) =>
      link.handler({ item: '1', refs, ...(check ? { check } : {}) }, context)
    return { store, uid, call }
  }

  it('fails a call naming someone else’s worker whole, even one the item already links', async () => {
    const { store, uid, call } = setup()
    await expect(call(['dispatch:ctx_owner', 'https://example.com/run'])).rejects.toThrow(
      /link only workers you started/
    )
    await expect(call(['dispatch:ctx_helper', 'https://example.com/run'])).resolves.toMatchObject({
      uid
    })
    expect(store.links(uid).map((entry) => entry.ref)).toEqual([
      'ctx_owner',
      'ctx_helper',
      'https://example.com/run'
    ])
    store.dispose()
  })

  it('only checks with check set: refused as the write would be, and nothing written', async () => {
    const { store, uid, call } = setup()
    await expect(call(['dispatch:ctx_owner'], true)).rejects.toThrow(
      /link only workers you started/
    )
    await expect(call(['automation:new'], true)).resolves.toBeNull()
    expect(store.links(uid).map((entry) => entry.ref)).toEqual(['ctx_owner'])
    store.dispose()
  })

  it('refuses with check set on a full item, as the write would, unless the link is already there', async () => {
    const { store, uid, call } = setup()
    const urls = Array.from(
      { length: 999 },
      (_, i) => ({ kind: 'url', ref: `https://e.test/${i}` }) as const
    )
    store.link(uid, urls, OWNER)
    await expect(call(['automation:new'], true)).rejects.toThrow('An item takes up to 1000 links.')
    await expect(call(['https://e.test/0'], true)).resolves.toBeNull()
    store.dispose()
  })

  it('refuses terminal handles and agent session ids with the worker-start pointer and saves nothing', async () => {
    const { store, uid, call } = setup()
    const sessionRef = 'orca_session_id:550e8400-e29b-41d4-a716-446655440000'

    await expect(call(['term_9f3c'])).rejects.toThrow(
      /orca orchestration worker-start --terminal term_9f3c --item 1 --spec/
    )
    await expect(call(['terminal:term_9f3c'])).rejects.toThrow(
      /orca orchestration worker-start --terminal term_9f3c --item 1 --spec/
    )
    await expect(call([sessionRef])).rejects.toThrow(
      new RegExp(`orca orchestration worker-start --terminal ${sessionRef} --item 1 --spec`)
    )
    await expect(call(['https://example.com/run', 'term_9f3c'])).rejects.toThrow(
      /orca orchestration worker-start --terminal term_9f3c --item 1 --spec/
    )

    expect(store.links(uid).map((entry) => entry.ref)).toEqual(['ctx_owner'])
    store.dispose()
  })

  it('keeps linking real file paths, including a real file whose name starts with term_', async () => {
    const { store, uid, call } = setup()
    const dir = mkdtempSync(join(tmpdir(), 'orca-item-link-'))
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      writeFileSync(join(dir, 'term_notes'), 'hello')
      const handler = BOT_ITEM_HANDLERS['bot item link']!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI handler reads only cwd, json, flags and client.call.
      const cliContext = {
        cwd: dir,
        json: true,
        flags: new Map<string, string | boolean>([
          ['id', '1'],
          ['ref', ['/tmp/report.md', 'term_notes.md', 'term_notes'].join(REPEATED_FLAG_SEPARATOR)]
        ]),
        client: {
          call: async (_method: string, params: { refs: string[] }) => {
            await call(params.refs)
            return { ok: true, result: { item: { number: 1 }, eventId: null } }
          }
        }
      } as unknown as HandlerContext

      await handler(cliContext)

      expect(store.links(uid).map(({ kind, ref }) => ({ kind, ref }))).toEqual([
        { kind: 'dispatch', ref: 'ctx_owner' },
        { kind: 'file', ref: '/tmp/report.md' },
        { kind: 'file', ref: 'term_notes' },
        { kind: 'file', ref: 'term_notes.md' }
      ])
    } finally {
      logSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
      store.dispose()
    }
  })
})
