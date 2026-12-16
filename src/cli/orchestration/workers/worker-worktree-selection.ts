import type { RuntimeWorktreeRecord } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { getPresentStringFlag } from '../../arguments/flags'
import { RuntimeClient } from '../../runtime/client'
import type { RuntimeClient as RuntimeClientType } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'
import { getRequiredWorktreeSelector } from '../../workspace-selection/workspace-selector'
import { resolveEnvironment } from '../../runtime/pairing/environments'
import type { WorkerListResult } from './worker-view-results'

async function worktreeShowClient(
  client: RuntimeClientType,
  on: string | undefined
): Promise<RuntimeClientType> {
  if (!on) {
    return client
  }
  const environment = await resolveEnvironment(client.userDataPath, on)
  return new RuntimeClient(client.userDataPath, undefined, null, environment.id)
}

export async function resolveOrchestrationWorktreeId(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClientType,
  on?: string
): Promise<string> {
  const selector = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
  const showClient = await worktreeShowClient(client, on)
  const shown = await showClient.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree: selector,
    matchFolderWorkspaces: true
  })
  return shown.result.worktree.id
}

export function workerListWorkspaceId(
  worker: WorkerListResult['workers'][number]
): string | undefined {
  return (
    worker.projection?.workspace?.id ??
    worker.resource?.worktreeId ??
    worker.worktreeId ??
    undefined
  )
}

export function assertWorktreeFilteredWorkerList(
  workers: WorkerListResult['workers'],
  worktreeId: string
): void {
  for (const worker of workers) {
    const workspaceId = workerListWorkspaceId(worker)
    if (workspaceId !== worktreeId) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The connected Orca runtime did not apply the requested --worktree filter, so no inventory was printed. Update the connected Orca runtime and retry.'
      )
    }
  }
}

export async function listWorkersForOrchestrationWorktree(
  client: RuntimeClientType,
  worktreeId: string
): Promise<WorkerListResult['workers']> {
  const workers: WorkerListResult['workers'] = []
  let cursor: string | undefined
  for (;;) {
    const list = await client.call<WorkerListResult>('orchestration.workerList', {
      paginate: true,
      worktreeId,
      ...(cursor ? { cursor } : {})
    })
    const page = list.result.workers
    assertWorktreeFilteredWorkerList(page, worktreeId)
    workers.push(...page)
    const nextCursor =
      list.result.page?.hasMore && list.result.page.nextCursor
        ? list.result.page.nextCursor
        : undefined
    if (!nextCursor) {
      break
    }
    cursor = nextCursor
  }
  return workers
}

export function assertWorkerShowTarget(flags: Map<string, string | boolean>): {
  dispatch?: string
  worktree: boolean
} {
  const dispatch = getPresentStringFlag(flags, 'dispatch')
  const worktree = flags.has('worktree')
  if (dispatch && worktree) {
    throw new RuntimeClientError('invalid_argument', 'Pass --dispatch or --worktree, not both.')
  }
  if (!dispatch && !worktree) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Missing target: pass --dispatch <dispatch_id> or --worktree <selector>.'
    )
  }
  if (dispatch !== undefined && dispatch.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --dispatch')
  }
  return { dispatch, worktree }
}

const LIVE_WORKER_STATES = new Set([
  'starting',
  'ready',
  'start_unknown',
  'stopping',
  'stop_unknown',
  'unsupervised'
])

export function resolveWorkerShowDispatchFromList(
  workers: WorkerListResult['workers'],
  worktreeId: string
): string {
  const matches = workers.filter((worker) => workerListWorkspaceId(worker) === worktreeId)
  if (matches.length === 0) {
    throw new RuntimeClientError(
      'dispatch_not_found',
      `No supervised worker Dispatch is recorded in workspace ${worktreeId}.`
    )
  }
  const live = matches.filter(
    (worker) =>
      worker.terminalState === 'active' ||
      LIVE_WORKER_STATES.has(worker.workerState) ||
      worker.projection?.liveness.verdict === 'live'
  )
  if (live.length > 1) {
    throw new RuntimeClientError(
      'ambiguous_target',
      `Several supervised workers are active in that workspace: ${live.map((worker) => worker.dispatchId).join(', ')}. Pass --dispatch.`
    )
  }
  const chosen = live[0] ?? matches[0]!
  return chosen.dispatchId
}

export function workerListRunScopeForWorktree(flags: Map<string, string | boolean>): {
  forceAllRuns: boolean
} {
  return { forceAllRuns: flags.has('worktree') && !flags.has('run') }
}

export async function resolveOptionalOrchestrationWorktreeId(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClientType,
  on?: string
): Promise<string | undefined> {
  if (!flags.has('worktree')) {
    return undefined
  }
  const raw = getPresentStringFlag(flags, 'worktree')
  if (raw === undefined || raw.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --worktree')
  }
  return await resolveOrchestrationWorktreeId(flags, cwd, client, on)
}
