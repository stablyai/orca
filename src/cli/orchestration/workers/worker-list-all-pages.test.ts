import { expect, it } from 'vitest'
import type { RuntimeRpcSuccess } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { readAllWorkerListPages } from './worker-list-all-pages'
import type { WorkerListResult } from './worker-view-results'

function page(dispatchId: string, nextCursor: string | null): RuntimeRpcSuccess<WorkerListResult> {
  return {
    id: 'request',
    ok: true,
    _meta: { runtimeId: 'runtime' },
    result: {
      workers: [
        {
          dispatchId,
          taskId: 'task',
          runId: 'run',
          workerState: 'working',
          dispatchStatus: 'running',
          agentTerminalHandle: null,
          terminalState: 'active'
        }
      ],
      counts: { active: 2 },
      page: { hasMore: nextCursor !== null, nextCursor, total: 2 }
    }
  }
}

it('keeps all worker pages and remote failures without adding snapshot counts twice', async () => {
  const first = page('first', 'next')
  first.result.warnings = [
    'Showing 1 of 2 Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.',
    'cached observation'
  ]
  const last = page('last', null)
  last.result.warnings = ['cached observation', 'later warning']
  last.result.partialHostErrors = [
    { environmentId: 'host', name: 'Server', code: 'offline', dispatchIds: ['last'] }
  ]
  const result = await readAllWorkerListPages(first, async (cursor) => {
    if (cursor !== 'next') {
      throw new Error('Unknown cursor')
    }
    return last
  })
  expect(result.result.workers.map((worker) => worker.dispatchId)).toEqual(['first', 'last'])
  expect(result.result.counts).toEqual({ active: 2 })
  expect(result.result.page).toEqual({ hasMore: false, nextCursor: null, total: 2 })
  expect(result.result.warnings).toEqual(['cached observation', 'later warning'])
  expect(result.result.partialHostErrors).toEqual([
    { environmentId: 'host', name: 'Server', code: 'offline', dispatchIds: ['last'] }
  ])
})

it('rejects a repeated cursor instead of looping or reporting a complete inventory', async () => {
  await expect(
    readAllWorkerListPages(page('first', 'next'), async () => page('last', 'next'))
  ).rejects.toMatchObject({ code: 'invalid_response' })
})

it('refuses to combine pages from different runtime incarnations', async () => {
  const restarted = page('last', null)
  restarted._meta.runtimeId = 'replacement-runtime'
  await expect(
    readAllWorkerListPages(page('first', 'next'), async () => restarted)
  ).rejects.toMatchObject({ code: 'incompatible_runtime' })
})

it('rejects a finished page that omits workers from the reported inventory', async () => {
  const truncated = page('remote-worker', null)
  truncated.result.warnings = ['Showing the newest 1 of 2 workers on paired servers.']
  await expect(
    readAllWorkerListPages(truncated, async () => {
      throw new Error('There is no remote continuation cursor')
    })
  ).rejects.toMatchObject({ code: 'invalid_response' })
})

it('requires stable target identity when the same home runtime forwards multiple pages', async () => {
  const first = page('first', 'next')
  first.result.page!.runtimeId = 'server-before-restart'
  const restarted = page('last', null)
  restarted.result.page!.runtimeId = 'server-after-restart'
  await expect(readAllWorkerListPages(first, async () => restarted, true)).rejects.toMatchObject({
    code: 'incompatible_runtime'
  })
  await expect(
    readAllWorkerListPages(page('first', 'next'), async () => page('last', null), true)
  ).rejects.toMatchObject({ code: 'incompatible_runtime' })
})

it('accepts a canonical empty inventory without requiring a server that never received the Run', async () => {
  const empty = page('unused', null)
  empty.result.workers = []
  empty.result.counts = {}
  empty.result.page!.total = 0
  const result = await readAllWorkerListPages(
    empty,
    async () => {
      throw new Error('An empty inventory has no continuation')
    },
    true
  )
  expect(result.result.workers).toEqual([])
  expect(result.result.page).toEqual({ total: 0, hasMore: false, nextCursor: null })
})
