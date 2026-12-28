import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationWorkerServer } from '../../../../../orchestration/federation/environment-transport'
import { callRemoteOwnedServer } from '../../../../../orchestration/federation/remote-owned/remote-owned-calls'
import { getSessionArchiveDispatch } from '../../../../../orchestration/db/session-archive/session-archive-records'
import { recordedStartOption } from '../../../../../orchestration/workers/session-archive/worker-turn-archiving'
import { ARCHIVE_HERE, archivedRepoSelector, type ArchiveHost } from './session-archive-relay'
import { serverHost, sourceHost, type MoveSource } from './worker-move-plan'

// The target may fetch from its remotes before it answers.
const BASIS_TIMEOUT_MS = 90_000
const MAX_CANDIDATES = 16

/**
 * Before the seal: the commits the worker's bundle may leave out, which the target's project holds
 * or fetched from its own remotes. Null when it cannot be asked: the seal falls back to the base.
 */
export async function confirmMoveBasis(
  runtime: OrcaRuntimeService,
  args: {
    dispatchId: string
    source: MoveSource
    target: OrchestrationWorkerServer | null
    repo: string | undefined
  }
): Promise<string[] | null> {
  try {
    const from = sourceHost(runtime, args.source)
    const repo = args.repo ?? (await moveRepoSelector(runtime, args.dispatchId, args.source, from))
    if (!repo) {
      return null
    }
    const host = await import('../../../../../orchestration/transfer/worker-transfer-host')
    const basesParams = { dispatch: args.dispatchId, since: null }
    const { bases } = await onHost<{ bases: string[] }>(
      runtime,
      from,
      'orchestration.workerTransferBases',
      basesParams,
      () => host.hostShareBases(runtime, basesParams)
    )
    const to = args.target ? serverHost(runtime, args.source.taskId, args.target) : ARCHIVE_HERE
    const havesParams = { dispatch: null, commits: bases.slice(0, MAX_CANDIDATES), repo }
    const { held } = await onHost<{ held: string[] }>(
      runtime,
      to,
      'orchestration.workerTransferHaves',
      havesParams,
      () => host.hostHeldCommits(runtime, havesParams)
    )
    // Only commits the source named: the answer can never widen what is left out.
    return held.filter((sha) => havesParams.commits.includes(sha))
  } catch (error) {
    console.warn('[orchestration] a move could not ask its target which commits it holds', error)
    return null
  }
}

/** The project the worker restores into on the target, as its archive or start options name it. */
async function moveRepoSelector(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  source: MoveSource,
  from: ArchiveHost
): Promise<string | null> {
  const archived = await archivedRepoSelector(runtime, { taskId: source.taskId, dispatchId }, from)
  if (archived || from.kind !== 'here') {
    return archived
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  return (
    (worker ? recordedStartOption(worker.start_options, 'repo') : null) ??
    getSessionArchiveDispatch(db, dispatchId)?.repo_selector ??
    null
  )
}

async function onHost<T>(
  runtime: OrcaRuntimeService,
  host: ArchiveHost,
  method: string,
  params: Record<string, unknown>,
  local: () => Promise<T>
): Promise<T> {
  if (host.kind === 'here') {
    return local()
  }
  const answer = await callRemoteOwnedServer(runtime, host.link, {
    method,
    params,
    timeoutMs: BASIS_TIMEOUT_MS,
    whileLink: ['open']
  })
  if (typeof answer !== 'object' || answer === null) {
    throw new Error(`${method} answered nothing.`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shape is fixed by the handler in worker-transfer-methods.ts, which calls the same host function as `local`; confirmMoveBasis filters what it keeps.
  return answer as T
}
