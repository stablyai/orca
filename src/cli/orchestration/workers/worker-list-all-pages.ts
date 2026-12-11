import type { RuntimeRpcSuccess } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { WorkerListResult } from './worker-view-results'

export async function readAllWorkerListPages(
  first: RuntimeRpcSuccess<WorkerListResult>,
  readNext: (cursor: string) => Promise<RuntimeRpcSuccess<WorkerListResult>>
): Promise<RuntimeRpcSuccess<WorkerListResult>> {
  const workers: WorkerListResult['workers'] = []
  const warnings = new Set<string>()
  const errors = new Map<string, NonNullable<WorkerListResult['partialHostErrors']>[number]>()
  const cursors = new Set<string>()
  let current = first
  while (true) {
    const page = current.result.page
    if (!page || current._meta.runtimeId !== first._meta.runtimeId) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The runtime changed or omitted worker pagination; no complete inventory was printed.'
      )
    }
    workers.push(...current.result.workers)
    for (const warning of current.result.warnings ?? []) {
      warnings.add(warning)
    }
    for (const error of current.result.partialHostErrors ?? []) {
      errors.set(JSON.stringify(error), error)
    }
    if (!page.hasMore) {
      return {
        ...first,
        result: {
          ...first.result,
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
