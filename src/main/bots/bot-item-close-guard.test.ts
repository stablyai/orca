import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import { BotItemsStore } from './bot-items-store'
import { BotItemLinkJoin } from './bot-items-link-join'
import type { BotWorkRuntime } from './bot-work-runtime'
import type { LivePrCheckResult } from './bot-item-close-guard'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { recordRemoteDispatchState } from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { settleRemoteAttemptHere } from '../runtime/orchestration/db/remote-owned/remote-placements'
import { botItemOpenWork, hasBotItemOpenWork } from '../../shared/bots/items/bot-item-open-work'
import { readServerOwnedWorkers } from './bot-work-server-owned-worker'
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

  it('treats locally abandoned server-owned workers as stopped while keeping unanswered stops live', async () => {
    const insertLink = db.db.prepare(
      `INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, server_name, state)
       VALUES (?, 'run_legacy_local', 'env_srv', 'fp_peer', 'fp_home', 'Build Box', ?)`
    )
    insertLink.run('conv_open', 'open')
    insertLink.run('conv_closed', 'closed')

    const insertDispatch = db.db.prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state, agent)
       VALUES (?, ?, 'run_legacy_local', 'env_srv', ?, 'dispatched', 'ready', 'codex')`
    )
    const entries = [
      { id: 'ctx_abandoned_open', conv: 'conv_open', how: 'abandoned' as const },
      { id: 'ctx_abandoned_closed', conv: 'conv_closed', how: 'abandoned' as const },
      { id: 'ctx_stopped_unanswered', conv: 'conv_open', how: 'stopped' as const }
    ]
    for (const entry of entries) {
      const task = db.createTask({ runId: 'run_legacy_local', spec: entry.id })
      insertDispatch.run(entry.id, entry.conv, task.id)
      settleRemoteAttemptHere(db, entry.id, entry.how)
    }

    const serverRuntime = {
      getOrchestrationDb: () => db,
      resolveOrchestrationWorkerServer: async () => {
        throw new Error('unexpected server lookup')
      }
    }
    const workers = await readServerOwnedWorkers(
      serverRuntime,
      entries.map((entry) => entry.id)
    )
    expect(workers.get('ctx_abandoned_open')).toMatchObject({ state: 'stopped', stopped: true })
    expect(typeof workers.get('ctx_abandoned_open')?.settledAt).toBe('number')
    expect(workers.get('ctx_abandoned_closed')).toMatchObject({ state: 'stopped', stopped: true })
    expect(workers.get('ctx_stopped_unanswered')).toMatchObject({
      state: 'working',
      stopped: false,
      settledAt: null
    })

    const h = createHarness()
    const abandonedItem = h.addItem('Abandoned remote', [
      { kind: 'dispatch', ref: 'ctx_abandoned_open' },
      { kind: 'dispatch', ref: 'ctx_abandoned_closed' }
    ])
    const abandonedViews = await h.context.runtime.botItems.join.readCloseGuardLinkViews(
      store.links(abandonedItem.uid)
    )
    expect(abandonedViews).toMatchObject([
      { kind: 'dispatch', state: 'stopped' },
      { kind: 'dispatch', state: 'stopped' }
    ])
    expect(hasBotItemOpenWork(botItemOpenWork(abandonedViews))).toBe(false)

    const stoppedItem = h.addItem('Unanswered stop', [
      { kind: 'dispatch', ref: 'ctx_stopped_unanswered' }
    ])
    const stoppedViews = await h.context.runtime.botItems.join.readCloseGuardLinkViews(
      store.links(stoppedItem.uid)
    )
    expect(stoppedViews).toMatchObject([{ kind: 'dispatch', state: 'working' }])
    expect(hasBotItemOpenWork(botItemOpenWork(stoppedViews))).toBe(true)

    recordRemoteDispatchState(db, 'ctx_abandoned_open', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
    const settled = await readServerOwnedWorkers(serverRuntime, ['ctx_abandoned_open'])
    expect(settled.get('ctx_abandoned_open')).toMatchObject({ state: 'completed', stopped: false })
  })
})
