import type { RuntimeRpcSuccess } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { WorkerListResult } from './worker-view-results'

export async function readAllWorkerListPages(
  first: RuntimeRpcSuccess<WorkerListResult>,
  readNext: (cursor: string) => Promise<RuntimeRpcSuccess<WorkerListResult>>,
  requirePageRuntimeId = false
): Promise<RuntimeRpcSuccess<WorkerListResult>> {
  const workers: WorkerListResult['workers'] = []
  const warnings = new Set<string>()
  const errors = new Map<string, NonNullable<WorkerListResult['partialHostErrors']>[number]>()
  const cursors = new Set<string>()
  let current = first
  while (true) {
    const page = current.result.page
    const emptyInventory =
      current === first &&
      current.result.workers.length === 0 &&
      page?.total === 0 &&
      !page.hasMore &&
      page.nextCursor === null
    if (
      !page ||
      current._meta.runtimeId !== first._meta.runtimeId ||
      page.runtimeId !== first.result.page?.runtimeId ||
      (requirePageRuntimeId && !page.runtimeId && !emptyInventory)
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The runtime changed or omitted worker pagination identity; no complete inventory was printed. Update the selected runtime and retry.'
      )
    }
    workers.push(...current.result.workers)
    for (const warning of current.result.warnings ?? []) {
      if (
        !/^Showing \d+ of \d+ Dispatches, newest first; more are on later pages\. Follow page\.nextCursor with --cursor\.$/.test(
          warning
        )
      ) {
        warnings.add(warning)
      }
    }
    for (const error of current.result.partialHostErrors ?? []) {
      errors.set(JSON.stringify(error), error)
    }
    if (!page.hasMore) {
      if (workers.length < first.result.page!.total) {
        throw new RuntimeClientError(
          'invalid_response',
          `Worker pagination ended after ${workers.length} of ${first.result.page!.total} workers; no complete inventory was printed. ${[...warnings].join(' ')}`.trim()
        )
      }
      const { warnings: _firstWarnings, ...firstResult } = first.result
      return {
        ...first,
        result: {
          ...firstResult,
          workers,
          page: { ...page, total: first.result.page!.total, hasMore: false, nextCursor: null },
          ...(warnings.size ? { warnings: [...warnings] } : {}),
          ...(errors.size ? { partialHostErrors: [...errors.values()] } : {})
        }
      }
    }
    if (!page.nextCursor || cursors.has(page.nextCursor)) {
      throw new RuntimeClientError(
        'invalid_response',
        'Worker pagination did not advance; no complete inventory was printed.'
      )
    }
    cursors.add(page.nextCursor)
    current = await readNext(page.nextCursor)
  }
}
