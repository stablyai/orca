import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import type { AutomationRunTrigger } from '../../shared/automations/history/automation-run'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { BotItemsStore } from './bot-items-store'
import { BotItemLinkJoin } from './bot-items-link-join'
import type { BotWorkRuntime } from './bot-work-runtime'
import {
  disposePrRefreshPool,
  inspectBotItemCloseGuard,
  type LivePrCheckResult,
  type LivePrRefresher
} from './bot-item-close-guard'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BOT_ITEMS_WRITE_METHODS } from '../runtime/rpc/methods/bots-items-write-methods'
import type * as WriteSupport from '../runtime/rpc/methods/bots-items-write-support'
import type * as CloseActsFor from '../runtime/rpc/methods/bots-items-close-acts-for'

const BOT = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const

vi.mock('../runtime/rpc/methods/bots-items-write-support', async (actual) => ({
  ...(await actual<typeof WriteSupport>()),
  writerOf: () => ({
    bot: { id: BOT.botId },
    actor: BOT,
    sessionId: BOT.chatId,
    source: { kind: 'home', title: 'Home Chat' }
  }),
  writeResult: async (_ctx: unknown, outcome: unknown) => outcome
}))

vi.mock('../runtime/rpc/methods/bots-items-close-acts-for', async (actual) => ({
  ...(await actual<typeof CloseActsFor>()),
  closingChatActsFor: async () => [{ kind: 'owner' }]
}))

const doneMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.done')!
const cancelMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.cancel')!
const setMethod = BOT_ITEMS_WRITE_METHODS.find((m) => m.name === 'bots.items.set')!

type TestAutomation = {
  id: string
  name: string
  enabled: boolean
  on: []
  once?: { by?: number }
}
type ActiveTurnRun = { automationId: string; trigger: AutomationRunTrigger }

function setActiveTurnRun(run: ActiveTurnRun | null): void {
  if (!run) {
    setStructuredAgentSessionHost(null)
    return
  }
  const opener = {
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Run' }],
      automationRun: {
        runId: 'run_1',
        automation: { id: run.automationId, name: 'Test automation' },
        trigger: run.trigger,
        instructionsLength: 1
      }
    }
  }
  const host = {
    currentWork: async () => ({ activeTurnOpener: () => opener })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close guard reads only currentWork/activeTurnOpener.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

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
    setStructuredAgentSessionHost(null)
    store.dispose()
    db.close()
  })

  function makeWorker(state: 'running' | 'completed' | 'failed'): string {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Work on PR' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    if (state === 'completed') {
      db.completeDispatch(dispatch.id)
    } else if (state === 'failed') {
      db.failDispatch(dispatch.id, 'Exited', { workerProcessExited: true })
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
      getOrchestrationDb: () => db,
      getOrchestrationFleetAgentStatusSnapshot: () => []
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
        botItems,
        getOrchestrationDb: () => db,
        bots: { list: () => [{ id: BOT.botId, name: 'Builder' }] },
        showAutomation: (id: string) => {
          const found = automations.find((a) => a.id === id)
          if (!found) {
            throw new Error('not found')
          }
          return found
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
      automations: [{ id: 'auto_1', name: 'Watch PR #54340', enabled: true, on: [], once: {} }],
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

  it('allows closing from a fired wait active turn while a queued wait still blocks', async () => {
    const h = createHarness({
      automations: [
        { id: 'auto_fired', name: 'Fired wait', enabled: true, on: [], once: {} },
        { id: 'auto_other', name: 'Other run', enabled: true, on: [], once: {} }
      ]
    })
    setActiveTurnRun({ automationId: 'auto_fired', trigger: 'event' })
    const fired = h.addItem('Fired wait item', [{ kind: 'automation', ref: 'auto_fired' }])
    await doneMethod.handler({ item: String(fired.number) }, h.context)
    expect(store.getStatus(fired.uid)).toBe('done')

    setActiveTurnRun({ automationId: 'auto_other', trigger: 'event' })
    const queued = h.addItem('Queued wait item', [{ kind: 'automation', ref: 'auto_fired' }])
    await expect(
      doneMethod.handler({ item: String(queued.number) }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      message: expect.stringMatching(/Active wait: automation:auto_fired/)
    })
    expect(store.getStatus(queued.uid)).toBe('working')
  })

  it('allows recurring context links while pending and manual-run waits still block', async () => {
    const h = createHarness({
      automations: [
        { id: 'auto_pending', name: 'Pending wait', enabled: true, on: [], once: {} },
        { id: 'auto_recurring', name: 'Schedule', enabled: true, on: [] },
        { id: 'auto_manual', name: 'Manual wait', enabled: true, on: [], once: {} }
      ]
    })
    const recurring = h.addItem('Recurring context', [
      { kind: 'automation', ref: 'auto_recurring' }
    ])
    await doneMethod.handler({ item: String(recurring.number) }, h.context)
    expect(store.getStatus(recurring.uid)).toBe('done')

    const pending = h.addItem('Pending wait item', [{ kind: 'automation', ref: 'auto_pending' }])
    await expect(
      doneMethod.handler({ item: String(pending.number) }, h.context)
    ).rejects.toMatchObject({
      code: 'item_has_open_work',
      message: expect.stringMatching(/Active wait: automation:auto_pending/)
    })
    expect(store.getStatus(pending.uid)).toBe('working')

    setActiveTurnRun({ automationId: 'auto_manual', trigger: 'manual' })
    const manual = h.addItem('Manual wait item', [{ kind: 'automation', ref: 'auto_manual' }])
    await expect(
      doneMethod.handler({ item: String(manual.number) }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })
    expect(store.getStatus(manual.uid)).toBe('working')
  })

  it('refreshes stale cached open PR once and allows close when PR is actually merged', async () => {
    const h = createHarness({
      prCache: { 'repo#merged': prInfo(53870, 'open', 'Already merged') },
      refreshPr: async (ref) => ({
        ref,
        number: 53870,
        url: 'https://github.com/stablyai/orca/pull/53870',
        state: 'merged',
        title: 'Already merged'
      })
    })
    const item = h.addItem('Landed PR', [{ kind: 'pr', ref: 'stablyai/orca#53870' }])

    await doneMethod.handler({ item: String(item.number), note: 'Merged on main' }, h.context)
    expect(h.refreshPr).toHaveBeenCalledTimes(1)
    expect(store.getStatus(item.uid)).toBe('done')
  })

  it('refreshes an uncached PR link and blocks when live GitHub reports it open', async () => {
    const h = createHarness({
      refreshPr: async (ref) => ({
        ref,
        number: 99999,
        url: 'https://github.com/stablyai/orca/pull/99999',
        state: 'open',
        title: 'Remote PR'
      })
    })
    const item = h.addItem('Remote PR item', [{ kind: 'pr', ref: 'stablyai/orca#99999' }])

    await expect(
      doneMethod.handler({ item: String(item.number) }, h.context)
    ).rejects.toMatchObject({ code: 'item_has_open_work' })
    expect(h.refreshPr).toHaveBeenCalledWith('stablyai/orca#99999')
  })

  it('skips GitHub refresh for already-merged PRs and allows override with --force --reason', async () => {
    const h = createHarness({
      prCache: {
        'repo#done': prInfo(101, 'merged', 'Done PR'),
        'repo#other': prInfo(202, 'open', 'External PR')
      }
    })
    const mergedItem = h.addItem('Merged already', [{ kind: 'pr', ref: 'stablyai/orca#101' }])
    await doneMethod.handler({ item: String(mergedItem.number) }, h.context)
    expect(h.refreshPr).not.toHaveBeenCalled()
    expect(store.getStatus(mergedItem.uid)).toBe('done')

    const auditItem = h.addItem('Review-only audit', [{ kind: 'pr', ref: 'stablyai/orca#202' }])
    await expect(
      doneMethod.handler({ item: String(auditItem.number), force: true }, h.context)
    ).rejects.toMatchObject({ code: 'invalid_argument' })

    await doneMethod.handler(
      {
        item: String(auditItem.number),
        force: true,
        reason: 'Review-only audit on external PR'
      },
      h.context
    )
    expect(h.refreshPr).not.toHaveBeenCalled()
    expect(store.getStatus(auditItem.uid)).toBe('done')
    expect(store.get(auditItem.uid)?.closeNote).toBe('Review-only audit on external PR')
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

  it('coalesces concurrent PR refreshes across callers and caps aggregate concurrency at 3 during slot handoff', async () => {
    const links = Array.from({ length: 10 }, (_, i) => ({
      kind: 'pr' as const,
      ref: `stablyai/orca#${1000 + i}`,
      pr: null
    }))
    let calls = 0
    let active = 0
    let peak = 0
    const pending: (() => void)[] = []
    const sharedRefresher: LivePrRefresher = async (ref) => {
      calls += 1
      active += 1
      peak = Math.max(peak, active)
      await new Promise<void>((resolve) => pending.push(resolve))
      active -= 1
      const num = Number(ref.split('#')[1])
      return {
        ref,
        number: num,
        url: `https://github.com/stablyai/orca/pull/${num}`,
        state: 'merged',
        title: `PR ${num}`
      }
    }
    const batch = Promise.all(
      Array.from({ length: 12 }, () => inspectBotItemCloseGuard(links, sharedRefresher))
    )
    expect(pending).toHaveLength(3)
    // Release one active slot and synchronously admit a new PR before microtasks run:
    // direct slot handoff keeps aggregate concurrency <= 3 instead of letting both run.
    pending.shift()!()
    const racingCaller = inspectBotItemCloseGuard(
      [{ kind: 'pr', ref: 'stablyai/orca#2000', pr: null }],
      sharedRefresher
    )
    while (pending.length > 0) {
      pending.shift()!()
      await Promise.resolve()
      await Promise.resolve()
    }
    const [results, racing] = await Promise.all([batch, racingCaller])
    expect(calls).toBe(11)
    expect(peak).toBe(3)
    expect(results.every((r) => r.openWork.pullRequests.length === 0)).toBe(true)
    expect(racing.openWork.pullRequests).toHaveLength(0)
  })

  it('catches synchronous throws in a PR refresher without leaking pool slots', async () => {
    let calls = 0
    const flakyRefresher: LivePrRefresher = (ref) => {
      calls += 1
      if (ref.endsWith('#1')) {
        throw new Error('sync boom')
      }
      return Promise.resolve({
        ref,
        number: 2,
        url: 'https://github.com/stablyai/orca/pull/2',
        state: 'merged',
        title: 'PR 2'
      })
    }
    const res = await inspectBotItemCloseGuard(
      [
        { kind: 'pr', ref: 'stablyai/orca#1', pr: null },
        { kind: 'pr', ref: 'stablyai/orca#2', pr: null }
      ],
      flakyRefresher
    )
    expect(calls).toBe(2)
    expect(res.openWork.pullRequests).toHaveLength(0)
  })

  it('readCloseGuardLinkViews omits tasks.result upstream, promotes finished workers, and full views keep reports', async () => {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Work on PR' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.completeDispatch(dispatch.id)
    db.updateTaskStatus(
      task.id,
      'completed',
      JSON.stringify({ subject: 'Done', body: 'x'.repeat(4096) })
    )

    const h = createHarness()
    const item = h.addItem('Completed worker', [{ kind: 'dispatch', ref: dispatch.id }])
    const rawLinks = store.links(item.uid)
    const selectSql: string[] = []
    const origPrepare = db.db.prepare.bind(db.db)
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('FROM tasks')) {
        selectSql.push(sql)
      }
      return origPrepare(sql)
    })
    try {
      const guardViews = await h.context.runtime.botItems.join.readCloseGuardLinkViews(rawLinks)
      expect(guardViews[0]).toMatchObject({ kind: 'dispatch', report: null })
      expect(selectSql.length).toBeGreaterThan(0)
      expect(selectSql.every((sql) => sql.includes('NULL AS result'))).toBe(true)
      // Flush deferred promotion (`setImmediate(keep)` -> `setImmediate(keepLater)`), then verify warm guard skips task queries.
      await new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)))
      selectSql.length = 0
      const warmViews = await h.context.runtime.botItems.join.readCloseGuardLinkViews(rawLinks)
      expect(warmViews[0]).toMatchObject({ kind: 'dispatch', state: 'stopped', report: null })
      expect(selectSql).toHaveLength(0)
    } finally {
      spy.mockRestore()
    }
    const fullViews = await h.context.runtime.botItems.views([item])
    expect(fullViews[0]?.links[0]).toMatchObject({
      kind: 'dispatch',
      report: { subject: 'Done' }
    })
  })

  it('bounds pending PR refresh queue, cancels aborted waiters without starving shared callers, and disposes cleanly', async () => {
    const started: { ref: string; signal?: AbortSignal; resolve: () => void }[] = []
    const refresher: LivePrRefresher = (ref, signal) =>
      new Promise((resolve) => {
        const num = Number(ref.split('#')[1])
        const finish = () =>
          resolve(
            signal?.aborted
              ? null
              : {
                  ref,
                  number: num,
                  url: `https://github.com/stablyai/orca/pull/${num}`,
                  state: 'merged',
                  title: `PR ${num}`
                }
          )
        signal?.addEventListener('abort', finish, { once: true })
        started.push({ ref, signal, resolve: finish })
      })

    // 40 distinct PRs across 4 callers: 3 active + 24 queued = 27 admitted max; excess 13 return null immediately.
    const acs = Array.from({ length: 4 }, () => new AbortController())
    const callers = acs.map((ac, c) =>
      inspectBotItemCloseGuard(
        Array.from({ length: 10 }, (_, i) => ({
          kind: 'pr' as const,
          ref: `stablyai/orca#${3000 + c * 10 + i}`,
          pr: null
        })),
        refresher,
        Date.now,
        ac.signal
      )
    )
    expect(started).toHaveLength(3)

    // Share one queued PR with a live survivor, then abort all 4 initial callers: queued entries drop except the survivor.
    const survivor = inspectBotItemCloseGuard(
      [{ kind: 'pr', ref: 'stablyai/orca#3003', pr: null }],
      refresher
    )
    for (const ac of acs) {
      ac.abort()
    }
    await Promise.all(callers)
    // All 3 initially active slots saw abort, so #3003 (the sole survivor) starts immediately next!
    expect(started.map((s) => s.ref)).toEqual([
      'stablyai/orca#3000',
      'stablyai/orca#3001',
      'stablyai/orca#3002',
      'stablyai/orca#3003'
    ])
    started[3]!.resolve()
    const survivorResult = await survivor
    expect(survivorResult.freshLinks[0]).toMatchObject({ kind: 'pr', pr: { state: 'merged' } })

    // Disposal aborts active refreshes and resolves queued ones with null without starting them.
    const activeCountBefore = started.length
    const disposeRun = inspectBotItemCloseGuard(
      Array.from({ length: 6 }, (_, i) => ({
        kind: 'pr' as const,
        ref: `stablyai/orca#${4000 + i}`,
        pr: null
      })),
      refresher
    )
    expect(started).toHaveLength(activeCountBefore + 3)
    disposePrRefreshPool(refresher)
    await disposeRun
    expect(started).toHaveLength(activeCountBefore + 3)
    expect(started.slice(activeCountBefore).every((s) => s.signal?.aborted)).toBe(true)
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

  it('hoists automation inventory lookup to once per close-guard inspection across many linked waits', async () => {
    const automations: TestAutomation[] = Array.from({ length: 50 }, (_, i) => ({
      id: `auto_${i}`,
      name: `Wait ${i}`,
      enabled: i === 0,
      on: []
    }))
    const h = createHarness({ automations })
    const item = h.addItem(
      'Many waits',
      Array.from({ length: 10 }, (_, i) => ({ kind: 'automation' as const, ref: `auto_${i}` }))
    )
    const rawLinks = store.links(item.uid)
    const views = await h.context.runtime.botItems.join.readCloseGuardLinkViews(rawLinks)
    expect(h.listAutomations).toHaveBeenCalledTimes(1)
    expect(views.filter((v) => v.kind === 'automation' && v.active)).toHaveLength(1)
    automations[0]!.enabled = false
    const updated = await h.context.runtime.botItems.join.readCloseGuardLinkViews(rawLinks)
    expect(h.listAutomations).toHaveBeenCalledTimes(2)
    expect(updated.filter((v) => v.kind === 'automation' && v.active)).toHaveLength(0)
  })

  it('reads server-owned remote worker state and host through close-guard link views', async () => {
    db.db
      .prepare(
        `INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, server_name, state)
         VALUES ('conv_1', 'run_legacy_local', 'env_srv', 'fp_peer', 'fp_home', 'Build Box', 'open')`
      )
      .run()
    const refs: { kind: 'dispatch'; ref: string }[] = []
    for (let i = 0; i < 2; i++) {
      const task = db.createTask({ runId: 'run_legacy_local', spec: `Remote task ${i}` })
      const dispatchId = `ctx_remote_${i}`
      db.db
        .prepare(
          `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state, agent)
           VALUES (?, 'conv_1', 'run_legacy_local', 'env_srv', ?, ?, ?, 'codex')`
        )
        .run(
          dispatchId,
          task.id,
          i === 0 ? 'dispatched' : 'completed',
          i === 0 ? 'ready' : 'succeeded'
        )
      refs.push({ kind: 'dispatch', ref: dispatchId })
    }
    const h = createHarness()
    const item = h.addItem('Remote workers', refs)
    const views = await h.context.runtime.botItems.join.readCloseGuardLinkViews(
      store.links(item.uid)
    )
    expect(views[0]).toMatchObject({ kind: 'dispatch', state: 'working', host: 'Build Box' })
    expect(views[1]).toMatchObject({ kind: 'dispatch', state: 'completed', host: 'Build Box' })
  })
})
