import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { BotItemsListReadSchema, type BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import { loadBotItemsList } from '#shared/bots/items/bot-items-list-load'
import type { BotItemPullRequest } from '#shared/bots/items/bot-items'
import { makeTestBot } from '../core/bot.test-fixture'
import type { BotWorkWorker } from '../work/bot-work-types'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_ITEMS_OWNER_METHODS } from '../../runtime/rpc/methods/bots/items/owner-methods'
import type { BotItemBotActor } from './bot-items-input'
import { LinkedWorkerStates } from './bot-items-linked-worker-states'
import { BotItemsHost } from './bot-items-runtime'
import { BotItemsStore } from './bot-items-store'

const AGENT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
const BOT: Bot = makeTestBot({ id: 'bot-1' })

const stores: BotItemsStore[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  stores.splice(0).forEach((store) => store.dispose())
})

function seedOpenItemsWithLinks(count: number): { store: BotItemsStore; refs: string[] } {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const refs: string[] = []
  for (let i = 0; i < count; i++) {
    const ref = `ctx_${i}`
    refs.push(ref)
    store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        title: `Open item ${i}`,
        status: 'working',
        links: [{ kind: 'dispatch', ref }]
      },
      AGENT,
      1_800_000_000_000 + i
    )
  }
  return { store, refs }
}

function makeHost(store: BotItemsStore): BotItemsHost {
  const fakeDb = {}
  return new BotItemsHost({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests spy on LinkedWorkerStates.readStates and workerPr directly.
    workRuntime: { getOrchestrationDb: () => fakeDb } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host wraps the in-memory store directly.
    db: { items: () => store as never, dispose: async () => {} },
    bots: () => [BOT],
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => 'Home Chat',
    chatExists: () => true,
    chatRoot: (id) => id,
    threadChats: () => [],
    automationRunChat: () => false,
    notify: () => {},
    sendMail: async () => true
  })
}

async function callOwnerList(
  host: BotItemsHost,
  rawParams: Record<string, unknown>,
  signal?: AbortSignal
): Promise<BotItemsListRead> {
  const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.list')!
  const params = method.params.parse(rawParams)
  const context = {
    signal,
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [BOT] },
      botItems: host,
      getOrchestrationDb: () => null
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these context fields.
  return (await method.handler(params, context as unknown as RpcContext)) as BotItemsListRead
}

function workerForRef(ref: string): BotWorkWorker {
  return {
    dispatchId: `${ref}_latest`,
    taskId: `task_${ref}`,
    title: `Title ${ref}`,
    agent: 'codex',
    state: 'completed',
    stopped: false,
    startFailed: false,
    host: 'local',
    hostName: null,
    worktreeId: `repo::/${ref}`,
    startedAt: 100,
    settledAt: 200
  }
}

function prForRef(ref: string, number: number): BotItemPullRequest {
  return {
    shown: true,
    ref: `stablyai/orca#${number}`,
    number,
    url: `https://github.com/stablyai/orca/pull/${number}`,
    state: 'open',
    checks: 'success',
    review: null,
    title: `PR ${ref}`,
    checkedAt: 1_000,
    worktreeId: `repo::/${ref}`
  }
}

describe('bots.items.owner.list bounded worker enrichment contract', () => {
  it.each([10, 100])(
    'caps PR probes at <=8, coalesces concurrent reads, stops all work past 6s, and preserves partial worker states for %i open items',
    async (count) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      const { store, refs } = seedOpenItemsWithLinks(count)
      const host = makeHost(store)

      const stateCalls: {
        refs: readonly string[]
        includeReports?: boolean
        includeReportBody?: boolean
      }[] = []
      vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockImplementation(
        async (ids, includeReports, includeReportBody) => {
          stateCalls.push({ refs: ids, includeReports, includeReportBody })
          return {
            states: new Map(
              ids.map((id) => [
                id,
                {
                  worker: workerForRef(id),
                  report: {
                    subject: `Subject ${id}`,
                    body: includeReportBody === false ? null : 'FULL_BODY'
                  },
                  reason: null
                }
              ])
            ),
            keep: () => {},
            stale: async () => false
          }
        }
      )

      let activePr = 0
      let peakPr = 0
      let startedPr = 0
      let stalledResolvers: (() => void)[] = []
      let stallMode = false
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on private workerPr for concurrency and expiry contract.
      const joinTarget = host.join as unknown as {
        workerPr: (worker: BotWorkWorker) => Promise<BotItemPullRequest | null>
      }
      vi.spyOn(joinTarget, 'workerPr').mockImplementation(async (worker) => {
        startedPr += 1
        activePr += 1
        peakPr = Math.max(peakPr, activePr)
        const ref = worker.dispatchId.replace('_latest', '')
        const index = Number(ref.replace('ctx_', ''))
        try {
          if (stallMode && startedPr > 2) {
            await new Promise<void>((resolve) => {
              stalledResolvers.push(resolve)
            })
            return prForRef(ref, index + 1)
          }
          await Promise.resolve()
          return prForRef(ref, index + 1)
        } finally {
          activePr -= 1
        }
      })

      // 1. Healthy concurrent summary owner.list reads coalesce snapshot and PR probes, capped at 8.
      const [firstHealthy, secondHealthy] = await Promise.all([
        callOwnerList(host, { botId: 'bot-1', summary: true }),
        callOwnerList(host, { botId: 'bot-1', summary: true })
      ])
      expect(firstHealthy.items).toHaveLength(count)
      expect(secondHealthy.items).toHaveLength(count)
      expect('workersTimedOut' in firstHealthy).toBe(false)
      expect(stateCalls).toHaveLength(1)
      expect(stateCalls[0]?.includeReportBody).toBe(false)
      expect(peakPr).toBe(8)
      expect(startedPr).toBe(count)

      // 2. 6s deadline expiry on PR probes: preserve resolved worker metadata + already-finished PRs,
      //    and launch 0 new PR lookups and 0 new report reads after expiry.
      stateCalls.length = 0
      peakPr = 0
      startedPr = 0
      stalledResolvers = []
      stallMode = true

      const timedOutCall = callOwnerList(host, { botId: 'bot-1', summary: true })
      await vi.advanceTimersByTimeAsync(6_000)
      const timedOut = BotItemsListReadSchema.parse(await timedOutCall)

      expect(timedOut.workersTimedOut).toBe(true)
      expect(timedOut.items).toHaveLength(count)
      expect(timedOut.counts.working).toBe(count)
      expect(peakPr).toBe(8)

      // Every item preserves resolved worker metadata (latest, state, title, report.subject).
      let preservedPrs = 0
      for (const item of timedOut.items) {
        const link = item.links[0]
        expect(link?.kind).toBe('dispatch')
        if (link?.kind === 'dispatch') {
          expect(link.state).toBe('completed')
          expect(link.latest).toBe(`${link.ref}_latest`)
          expect(link.title).toBe(`Title ${link.ref}`)
          expect(link.report).toEqual({ subject: `Subject ${link.ref}`, body: null })
          if (link.pr !== null) {
            preservedPrs += 1
          }
        }
      }
      expect(preservedPrs).toBe(2)

      const prProbesAtExpiry = startedPr
      const reportReadsAtExpiry = stateCalls.length
      expect(prProbesAtExpiry).toBe(10)
      expect(reportReadsAtExpiry).toBe(1)

      // Release all stalled probes after expiry: 0 new PR probes and 0 new report reads may start.
      for (const release of stalledResolvers) {
        release()
      }
      stalledResolvers = []
      await Promise.resolve()
      await new Promise((resolve) => setImmediate(resolve))
      expect(startedPr - prProbesAtExpiry).toBe(0)
      expect(stateCalls.length - reportReadsAtExpiry).toBe(0)

      // 3. Client merge with previous healthy list retains all PRs without flickering.
      const merged = await loadBotItemsList(async () => timedOut, firstHealthy, {
        whole: true,
        parts: [],
        more: false
      })
      expect('workersTimedOut' in merged).toBe(false)
      expect(merged.items).toHaveLength(count)
      for (const item of merged.items) {
        const link = item.links[0]
        expect(link?.kind === 'dispatch' && link.pr !== null).toBe(true)
      }

      // 4. Subsequent healthy read still succeeds for all N items (timeout was never cached as missing).
      stallMode = false
      const recovered = await callOwnerList(host, { botId: 'bot-1', summary: true })
      expect('workersTimedOut' in recovered).toBe(false)
      expect(
        recovered.items.every(
          (item) => item.links[0]?.kind === 'dispatch' && item.links[0].pr !== null
        )
      ).toBe(true)
      expect(refs).toHaveLength(count)
    }
  )

  it('bounds snapshot timeout at 6s, skips linkless/needsYouOnly joins, preserves non-summary full body, and honors context.signal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { store } = seedOpenItemsWithLinks(10)
    const host = makeHost(store)

    const heldSnapshot =
      Promise.withResolvers<Awaited<ReturnType<LinkedWorkerStates['readStates']>>>()
    let readStatesCalls = 0
    let lastIncludeReportBody: boolean | undefined
    vi.spyOn(LinkedWorkerStates.prototype, 'readStates').mockImplementation(
      async (ids, _includeReports, includeReportBody) => {
        readStatesCalls += 1
        lastIncludeReportBody = includeReportBody
        if (includeReportBody === false) {
          return heldSnapshot.promise
        }
        return {
          states: new Map(
            ids.map((id) => [
              id,
              { worker: workerForRef(id), report: { subject: 'Full', body: 'COMPLETE_BODY' } }
            ])
          ),
          keep: () => {},
          stale: async () => false
        }
      }
    )
    let prCalls = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on private workerPr.
    const joinTarget = host.join as unknown as { workerPr: () => Promise<null> }
    vi.spyOn(joinTarget, 'workerPr').mockImplementation(async () => {
      prCalls += 1
      return null
    })

    // Snapshot timeout returns authoritative rows + workersTimedOut: true with state: 'unknown'.
    const pending = callOwnerList(host, { botId: 'bot-1', summary: true })
    await vi.advanceTimersByTimeAsync(6_000)
    const timedOut = await pending
    expect(timedOut.workersTimedOut).toBe(true)
    expect(timedOut.items).toHaveLength(10)
    expect(timedOut.items[0]?.links[0]).toMatchObject({ kind: 'dispatch', state: 'unknown' })
    expect(prCalls).toBe(0)

    // Resolving the stalled snapshot after expiry starts 0 PR probes and 0 new report reads.
    heldSnapshot.resolve({
      states: new Map(),
      keep: () => {},
      stale: async () => false
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(prCalls).toBe(0)
    expect(readStatesCalls).toBe(1)

    // needsYouOnly skips readLinkedWorkers completely.
    readStatesCalls = 0
    await callOwnerList(host, { botId: 'bot-1', summary: true, needsYouOnly: true })
    expect(readStatesCalls).toBe(0)

    // Non-summary caller still gets full report body.
    const full = await callOwnerList(host, { botId: 'bot-1', summary: false })
    expect(lastIncludeReportBody).toBe(true)
    expect('workersTimedOut' in full).toBe(false)
    expect(full.items[0]?.links[0]).toMatchObject({
      kind: 'dispatch',
      report: { subject: 'Full', body: 'COMPLETE_BODY' }
    })

    // Aborted context.signal stops the list request before reading workers.
    const abortController = new AbortController()
    abortController.abort(new Error('navigation_aborted'))
    await expect(
      callOwnerList(host, { botId: 'bot-1', summary: true }, abortController.signal)
    ).rejects.toThrow('navigation_aborted')
  })
})
