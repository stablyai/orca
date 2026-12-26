import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { BotItemLinkView } from '../../../shared/bots/items/bot-items'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import { ownerStatusShouldWake, readOwnerCloseInactiveWorkLinks } from './bot-item-passive-wake'
import { LinkedWorkerStates } from './bot-items-linked-worker-states'
import { BotItemLinkJoin } from './bot-items-link-join'

it('matches a pr link to its cached PR when the repository casing differs', () => {
  const url = 'https://github.com/StablyAI/Orca/pull/42'
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PR links read no worker state.
    {} as never,
    () => ({
      pr: {
        'repo:branch': {
          data: {
            number: 42,
            title: 'Fix parser',
            url,
            state: 'open',
            checksStatus: 'success',
            updatedAt: '2026-12-01T00:00:00Z',
            mergeable: 'MERGEABLE'
          },
          fetchedAt: 1_000
        }
      },
      issue: {}
    })
  )

  expect(
    join.linkView(
      { itemUid: 'item-1', kind: 'pr', ref: 'stablyai/orca#42', addedEvent: 1 },
      undefined
    )
  ).toMatchObject({
    kind: 'pr',
    ref: 'stablyai/orca#42',
    pr: { shown: true, url, state: 'open', title: 'Fix parser' }
  })
})

it('matches a www.github.com issue link to its cached issue', () => {
  const url = 'https://github.com/StablyAI/Orca/issues/42'
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: URL links read no worker state.
    {} as never,
    () => ({
      pr: {},
      issue: {
        'stablyai/orca#42': {
          data: {
            number: 42,
            title: 'Fix issue lookup',
            state: 'open',
            url,
            labels: []
          },
          fetchedAt: 1_000
        }
      }
    })
  )

  expect(
    join.linkView(
      {
        itemUid: 'item-1',
        kind: 'url',
        ref: 'https://www.github.com/stablyai/orca/issues/42#issuecomment-1',
        addedEvent: 1
      },
      undefined
    )
  ).toEqual({
    kind: 'url',
    ref: 'https://www.github.com/stablyai/orca/issues/42#issuecomment-1',
    issue: { title: 'Fix issue lookup', state: 'open' }
  })
})

describe('item worker links', () => {
  let db: OrchestrationDb
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    db.close()
  })

  function failedWorker(
    error: string,
    startOptions: { agent?: string } = { agent: 'codex' }
  ): string {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Polish the strip' })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions
    })
    db.dispatchCompletion.failDispatch(dispatch.id, error, { workerProcessExited: true })
    return dispatch.id
  }

  function newJoin(): BotItemLinkJoin {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker with no terminal reads the DB and an empty status snapshot only.
    const runtime = {
      getOrchestrationDb: () => db,
      getOrchestrationFleetAgentStatusSnapshot: () => []
    } as unknown as BotWorkRuntime
    const join = new BotItemLinkJoin(runtime, () => ({ pr: {}, issue: {} }))
    db.workerStatusListener = (dispatchId, change) =>
      join.workersWritten(dispatchId === null ? [] : [dispatchId], change === 'deleted')
    return join
  }

  async function itemLink(
    dispatchId: string,
    join = newJoin()
  ): Promise<Extract<BotItemLinkView, { kind: 'dispatch' }>> {
    const reads = await join.readLinkedWorkers([dispatchId])
    const view = join.linkView(
      { itemUid: 'item', kind: 'dispatch', ref: dispatchId, addedEvent: 1 },
      reads.get(dispatchId)
    )
    if (view.kind !== 'dispatch') {
      throw new Error('expected a dispatch link')
    }
    return view
  }

  async function itemLinkKept(dispatchId: string, join: BotItemLinkJoin) {
    const link = await itemLink(dispatchId, join)
    for (let turn = 0; turn < 2; turn++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    return link
  }

  it.each([
    [true, 65_536, true],
    [false, 999_996, true],
    [false, 999_997, false]
  ] as const)(
    'keeps compact subjects and caches full reports within budget (guard=%s, body=%i)',
    async (guard, size, fits) => {
      const id = failedWorker('exit')
      const body = 'x'.repeat(size)
      db.taskStatus.updateTaskStatus(
        db.dispatches.getDispatchContextById(id)!.task_id,
        'failed',
        JSON.stringify({ subject: 'Done', body })
      )
      const join = newJoin()
      if (guard) {
        await join.readLinkedWorkers([id], { includeReports: false })
        for (let i = 0; i < 2; i++) {
          await new Promise((resolve) => setImmediate(resolve))
        }
      }
      const compact = async () =>
        (await join.readLinkedWorkers([id], { ownerDetail: true })).get(id)?.report
      expect(await compact()).toEqual({ subject: 'Done', body: null })
      for (let i = 0; i < 2; i++) {
        await new Promise((resolve) => setImmediate(resolve))
      }
      const reads = vi.spyOn(orchestrationReader(), 'read')
      const reportReads = () =>
        reads.mock.calls.filter(([, name]) => name === 'linkedWorkerReportsAndReasons').length
      expect(await compact()).toEqual({ subject: 'Done', body: null })
      expect(reportReads()).toBe(0)
      expect((await itemLink(id, join)).report).toEqual({ subject: 'Done', body })
      expect(reportReads()).toBe(1)
      reads.mockClear()
      expect((await itemLink(id, join)).report).toEqual({ subject: 'Done', body })
      expect(reportReads()).toBe(fits ? 0 : 1)
      reads.mockClear()
      expect(await compact()).toEqual({ subject: 'Done', body: null })
      expect(reportReads()).toBe(0)
      expect(join['states']['keptChars']).toBe(fits ? size + 4 : 4)
    }
  )

  it.each([10, 2001])(
    'limits presentation retries but still wakes for a follow-up after %i ms',
    async (elapsed) => {
      const ref = failedWorker('exit')
      const join = newJoin()
      await itemLinkKept(ref, join)
      let now = 0
      vi.spyOn(performance, 'now').mockImplementation(() => now)
      const original = LinkedWorkerStates.prototype.readStates
      const read = vi.spyOn(LinkedWorkerStates.prototype, 'readStates')
      read.mockImplementationOnce(async function (this: LinkedWorkerStates, ...args) {
        const result = await original.apply(this, args)
        const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Follow-up' })
        db.workerStarts.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 10,
          taskId: task.id,
          followUpOf: ref,
          startOptions: { agent: 'codex' }
        })
        now += elapsed
        return result
      })
      const links = [{ kind: 'dispatch', ref, itemUid: 'uid', addedEvent: 1 }] as const
      const inactiveWorkLinks = await readOwnerCloseInactiveWorkLinks(join, links)
      expect(
        ownerStatusShouldWake(
          { status: 'working', assigneeKind: null },
          { to: 'done', inactiveWorkLinks },
          'uid',
          false,
          false,
          () => links
        )
      ).toBe(true)
      read.mockClear().mockImplementation(async () => {
        now += elapsed
        return { states: new Map(), keep: () => {}, stale: async () => true }
      })
      await join.readLinkedWorkers([ref], { ownerDetail: true })
      expect(read).toHaveBeenCalledTimes(elapsed < 2000 ? 2 : 1)
    }
  )
})
