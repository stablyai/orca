import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { BotItemsStore } from './bot-items-store'
import { BotItemLinkJoin } from './bot-items-link-join'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import type { LivePrCheckResult } from './bot-item-close-guard'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BOT_ITEMS_WRITE_METHODS } from '../../runtime/rpc/methods/bots/items/write-methods'
import type * as WriteSupport from '../../runtime/rpc/methods/bots/items/write-support'
import type * as TurnOrigin from '../../runtime/rpc/methods/orchestration/messaging/bot-turn-origin'
import type * as CloseActsFor from '../../runtime/rpc/methods/bots/items/close-acts-for'

const BOT = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const

vi.mock('../../runtime/rpc/methods/bots/items/write-support', async (actual) => ({
  ...(await actual<typeof WriteSupport>()),
  writerOf: () => ({
    bot: { id: BOT.botId },
    actor: BOT,
    sessionId: BOT.chatId,
    source: { kind: 'home', title: 'Home Chat' }
  }),
  writeResult: async (_ctx: unknown, outcome: unknown) => outcome
}))

vi.mock('../../runtime/rpc/methods/bots/items/close-acts-for', async (actual) => ({
  ...(await actual<typeof CloseActsFor>()),
  closingChatActsFor: async () => [{ kind: 'owner' }]
}))

vi.mock('../../runtime/rpc/methods/orchestration/messaging/bot-turn-origin', async (actual) => ({
  ...(await actual<typeof TurnOrigin>()),
  shouldSuppressSlackOriginAsk: async () => false
}))

const doneMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.done')!
const cancelMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.cancel')!
const setMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.set')!

type TestAutomation = { id: string; name: string; enabled: boolean; on: [] }

function prInfo(
  number: number,
  state: PRInfo['state'],
  title = `PR #${number}`
): { data: PRInfo; fetchedAt: number } {
  return {
    data: {
      number,
      title,
      url: `https://github.com/stablyai/orca/pull/${number}`,
      state,
      checksStatus: 'success',
      updatedAt: '2026-12-01T00:00:00Z',
      mergeable: 'MERGEABLE'
    },
    fetchedAt: 1_000
  }
}

describe('bot item close guard', () => {
  let db: OrchestrationDb
  let store: BotItemsStore

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    store = BotItemsStore.open(':memory:')
  })

  afterEach(() => {
    store.dispose()
    db.close()
  })

  function makeWorker(state: 'running' | 'completed' | 'failed'): string {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Work on PR' })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    if (state === 'completed') {
      db.dispatchCompletion.completeDispatch(dispatch.id)
    } else if (state === 'failed') {
      db.dispatchCompletion.failDispatch(dispatch.id, 'Exited', { workerProcessExited: true })
    }
    return dispatch.id
  }

  function createHarness(
    options: {
      prCache?: PersistedState['githubCache']['pr']
      automations?: TestAutomation[]
      refreshPr?: (ref: string) => Promise<LivePrCheckResult | null>
    } = {}
  ) {
    let cache: PersistedState['githubCache'] = { pr: options.prCache ?? {}, issue: {} }
    const automations = options.automations ?? []
    const refreshPr = vi.fn(options.refreshPr ?? (async () => null))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise real BotItemLinkJoin with in-memory DB.
    const workRuntime = {
      parts: {
        orchestration: {
          getOrchestrationDb: () => db,
          getOrchestrationFleetAgentStatusSnapshot: () => []
        },
        host: { getAgentStatusSnapshotFn: null },
        agents: { checkTerminalAgentPresence: async () => null }
      }
    } as unknown as BotWorkRuntime
    const listAutomations = vi.fn(() => automations)
    const join = new BotItemLinkJoin(workRuntime, () => cache, listAutomations)

    const remote = {
      byNumber: async (n: number) => store.byNumber(n),
      get: async (uid: string) => store.get(uid),
      links: async (uid: string) => store.links(uid),
      close: async (...args: Parameters<BotItemsStore['close']>) => store.close(...args),
      set: async (...args: Parameters<BotItemsStore['set']>) => store.set(...args)
    }

    const botItems = {
      store: () => remote,
      join,
      views: (items: { uid: string }[]) =>
        Promise.all(
          items.map(async (item) => {
            const rawLinks = store.links(item.uid)
            const dispatchRefs = rawLinks.flatMap((l) => (l.kind === 'dispatch' ? [l.ref] : []))
            const workers = await join.readLinkedWorkers(dispatchRefs)
            return {
              uid: item.uid,
              links: rawLinks.map((l) => join.linkView(l, workers.get(l.ref)))
            }
          })
        ),
      refreshPrState: (ref: string) => refreshPr(ref)
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers only access these runtime fields.
    const context = {
      runtime: {
        parts: {
          bots: {
            botItems,
            records: { list: () => [{ id: BOT.botId, name: 'Builder' }] }
          },
          orchestration: { getOrchestrationDb: () => db },
          commands: {
            automations: {
              show: (id: string) => {
                const found = automations.find((a) => a.id === id)
                if (!found) {
                  throw new Error('not found')
                }
                return found
              }
            }
          }
        }
      }
    } as unknown as Parameters<typeof doneMethod.handler>[1]

    const addItem = (
      title: string,
      links: { kind: 'dispatch' | 'pr' | 'url' | 'file' | 'automation'; ref: string }[] = [],
      status: 'planned' | 'working' = 'working'
    ) => {
      const { uid } = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: 'Home Chat' },
          title,
          status,
          links
        },
        BOT
      )
      return store.get(uid)!
    }

    return {
      context,
      refreshPr,
      listAutomations,
      addItem,
      getCache: () => cache,
      setCache: (next: PersistedState['githubCache']) => {
        cache = next
      }
    }
  }

  it('blocks done and cancel on open/draft PRs, live workers, and active waits with actionable guidance', async () => {
    const liveWorker = makeWorker('running')
    const h = createHarness({
      prCache: { 'repo#open': prInfo(54340, 'draft', 'Open PR') },
      automations: [{ id: 'auto_1', name: 'Watch PR #54340', enabled: true, on: [] }],
      refreshPr: async (ref) => ({
        ref,
        number: 54340,
        url: 'https://github.com/stablyai/orca/pull/54340',
        state: 'draft',
        title: 'Open PR'
      })
    })
    const item = h.addItem('Ship guard', [
      { kind: 'pr', ref: 'stablyai/orca#54340' },
      { kind: 'dispatch', ref: liveWorker },
      { kind: 'automation', ref: 'auto_1' }
    ])

    await expect(
      doneMethod.handler({ item: String(item.number) }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      message: expect.stringMatching(
        /stablyai\/orca#54340 \(draft\)[\s\S]*Live worker: dispatch:[\s\S]*Active wait: automation:auto_1[\s\S]*--force --reason/
      )
    })
    expect(store.getStatus(item.uid)).toBe('working')

    await expect(
      cancelMethod.handler({ item: String(item.number), reason: 'Dropped' }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      message: expect.stringMatching(/--force/)
    })
    expect(store.getStatus(item.uid)).toBe('working')

    await expect(
      setMethod.handler({ item: String(item.number), status: 'done' }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })
    expect(store.getStatus(item.uid)).toBe('working')
  })

  it('aborts close with item_changed if a new link arrives while PR refresh is in flight', async () => {
    let injectConcurrentLink = (): void => {}
    const h = createHarness({
      refreshPr: async (ref) => {
        injectConcurrentLink()
        return {
          ref,
          number: 800,
          url: 'https://github.com/stablyai/orca/pull/800',
          state: 'merged',
          title: 'Merged'
        }
      }
    })
    const item = h.addItem('Race item', [{ kind: 'pr', ref: 'stablyai/orca#800' }])
    injectConcurrentLink = () => {
      store.link(item.uid, [{ kind: 'pr', ref: 'stablyai/orca#801' }], BOT)
    }

    await expect(
      doneMethod.handler({ item: String(item.number) }, h.context)
    ).rejects.toMatchObject({ code: 'item_changed' })
    expect(store.getStatus(item.uid)).toBe('working')
  })

  it('keeps cached open PRs blocked when live refresh fails (e.g. private repo 404 or offline)', async () => {
    const h = createHarness({
      prCache: { 'repo#private': prInfo(777, 'open', 'Private PR') },
      refreshPr: async () => null
    })
    const item = h.addItem('Private PR item', [{ kind: 'pr', ref: 'stablyai/orca#777' }])

    await expect(
      doneMethod.handler({ item: String(item.number) }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })
    expect(h.refreshPr).toHaveBeenCalledTimes(1)
    expect(store.getStatus(item.uid)).toBe('working')
  })

  it('aborts guarded close without closing the item when the RPC signal aborts during PR refresh', async () => {
    const ac = new AbortController()
    const h = createHarness({
      refreshPr: async () => {
        ac.abort()
        return null
      }
    })
    const item = h.addItem('Aborted close', [{ kind: 'pr', ref: 'stablyai/orca#5555' }])
    const ctxWithSignal = { ...h.context, signal: ac.signal }
    await expect(doneMethod.handler({ item: String(item.number) }, ctxWithSignal)).rejects.toThrow()
    expect(store.getStatus(item.uid)).toBe('working')
  })

  it('never tells an assistant that asks in the chat to ask a question its card already asks', async () => {
    const h = createHarness()
    const { runtime } = h.context
    let origin: object | null = { source: 'slack', accountId: 'acct-1' }
    let comes = true
    Object.assign(runtime.parts.bots.records, {
      workChoices: () => ({ codeWork: 'workers', questions: 'chat' })
    })
    Object.assign(runtime.parts.bots.botItems.store(), { itemSlackOrigin: async () => origin })
    Object.assign(runtime.parts.bots.botItems, { slackDrain: { cardComes: async () => comes } })
    const ask = () =>
      setMethod.handler(
        {
          item: h.addItem('Pick a color').uid,
          status: 'needs_you',
          ask: { questions: [{ prompt: 'Which one?', options: [{ label: 'Blue' }] }] }
        },
        h.context
      )

    const card = await ask()
    expect(card).toMatchObject({ slackQuestion: expect.stringContaining("Don't repeat it") })
    expect(card).not.toHaveProperty('advice')
    comes = false
    const words = await ask()
    expect(words).toMatchObject({ slackQuestion: expect.stringContaining('in plain words') })
    expect(words).not.toHaveProperty('advice')
    origin = null
    expect(await ask()).toMatchObject({ advice: { tip: expect.stringContaining('in the chat') } })
  })
})
