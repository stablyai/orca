import {
  BOT_WORKER_ARCHIVE_READ_METHOD,
  classifyBotWorkerArchiveError,
  mapWorkerReadToBotArchiveResult,
  unavailableArchiveMessage,
  type BotWorkerArchiveAttempt,
  type BotWorkerArchiveReadResult,
  type BotWorkerArchiveUnavailableReason
} from '#shared/bots/work/bot-worker-archive'
import type { BotChatTreeDispatch } from '#shared/bots/chat-tree/bot-chat-tree-model'
import {
  BotWorkerArchiveRead,
  type BotWorkerArchiveReadParams
} from '#shared/rpc-contract/bots-work-params'
import {
  resolveBotPlacedDispatch,
  runtimeBotPlacedDispatchHost,
  type BotChatTreeHost
} from '../../../../../bots/chat-tree/bot-chat-tree-host'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  resolvePinnedFederatedServer,
  resolvePinnedRemoteServer
} from '../../../../orchestration/legacy-remote-home/pinned-federated-server'
import { readFederatedWorkerArchiveOnly } from '../../../../orchestration/legacy-remote-home/federated-worker-read'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import {
  SETTLED_DISPATCH_CONTEXT_STATUSES,
  WORKER_SETTLED_STATE_SET
} from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { isWorkerOutputReference } from '../../../../orchestration/workers/archives/worker-output-archive'
import { failedWorkerStartHasOutput } from '../../../../orchestration/workers/turn-stops/failed-worker-start-report'
import type {
  DispatchContextRow,
  WorkerDispatchRow
} from '../../../../orchestration/db/orchestration-records'
import { inspectWorkerTerminal } from '../../orchestration/worker/observation/worker-observation'
import {
  readArchivedWorkerOutput,
  readReleasingOrReleasedWorkerOutput,
  readSettledMissingWorkerOutput
} from '../../orchestration/worker/output/worker-archive-read'
import { assertWorkerArchiveNotDeleted } from '../../orchestration/worker/output/worker-archive-deletion'
import { defineMethod, notShared, type RpcContext } from '../../../core'

function unavailable(
  dispatchId: string,
  reason: BotWorkerArchiveUnavailableReason,
  attempt: BotWorkerArchiveAttempt | null = null
): BotWorkerArchiveReadResult {
  return {
    status: 'unavailable',
    reason,
    dispatchId,
    attempt,
    message: unavailableArchiveMessage(reason)
  }
}

function buildAttempt(
  placed: BotChatTreeDispatch,
  dispatch: DispatchContextRow,
  worker: WorkerDispatchRow | undefined
): BotWorkerArchiveAttempt {
  return {
    dispatchId: dispatch.id,
    taskId: dispatch.task_id,
    title: placed.title ?? dispatch.task_id,
    branch: null,
    worktreeId: worker?.worktree_id ?? placed.worktreeId ?? null,
    workerState: worker?.state ?? 'unsupervised',
    startedAt: placed.startedAt !== undefined && placed.startedAt > 0 ? placed.startedAt : null,
    settledAt: placed.settled && !placed.undated && placed.at > 0 ? placed.at : null,
    provider: null
  }
}

async function readRemoteOwnedWorkerArchive(
  runtime: OrcaRuntimeService,
  placed: BotChatTreeDispatch,
  params: BotWorkerArchiveReadParams
): Promise<BotWorkerArchiveReadResult> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const [remoteOwned] = await orchestrationReader().read(db, 'serverOwnedWorkerRows', {
    dispatchIds: [params.dispatchId]
  })
  if (!remoteOwned) {
    return unavailable(params.dispatchId, 'not_found_or_expired')
  }
  const attempt: BotWorkerArchiveAttempt = {
    dispatchId: remoteOwned.dispatch_id,
    taskId: remoteOwned.task_id,
    title: placed.title ?? remoteOwned.task_id,
    branch: null,
    worktreeId: remoteOwned.worktree_id ?? placed.worktreeId ?? null,
    workerState: remoteOwned.worker_state ?? remoteOwned.status,
    startedAt: placed.startedAt !== undefined && placed.startedAt > 0 ? placed.startedAt : null,
    settledAt: placed.settled && !placed.undated && placed.at > 0 ? placed.at : null,
    provider: null
  }
  const originHostId = toRuntimeExecutionHostId(remoteOwned.environment_id)
  if (
    (params.expectedHostId && params.expectedHostId !== originHostId) ||
    !remoteOwned.link_state ||
    remoteOwned.link_state === 'closed' ||
    !remoteOwned.peer_fingerprint
  ) {
    return unavailable(params.dispatchId, 'host_mismatch', attempt)
  }
  try {
    const server = await resolvePinnedRemoteServer(
      runtime,
      remoteOwned.environment_id,
      remoteOwned.peer_fingerprint,
      remoteOwned.server_name ?? remoteOwned.environment_id
    )
    const remote = await readFederatedWorkerArchiveOnly({
      runtime,
      server,
      peerFingerprint: remoteOwned.peer_fingerprint,
      dispatchId: params.dispatchId,
      source: params.source,
      cursor: params.cursor,
      limit: params.limit
    })
    return mapWorkerReadToBotArchiveResult(attempt, remote, {
      fromCursor: params.cursor !== undefined
    })
  } catch (error) {
    return mapArchiveError(params.dispatchId, error, attempt)
  }
}

function mapArchiveError(
  dispatchId: string,
  error: unknown,
  attempt: BotWorkerArchiveAttempt
): BotWorkerArchiveReadResult {
  return error instanceof OrchestrationError
    ? unavailable(dispatchId, classifyBotWorkerArchiveError(error.code, error.message), attempt)
    : unavailable(dispatchId, 'unavailable', attempt)
}

export async function readBotWorkerArchive(
  runtime: OrcaRuntimeService,
  params: BotWorkerArchiveReadParams,
  options: {
    host?: BotChatTreeHost
    isPeerCaller?: boolean
  } = {}
): Promise<BotWorkerArchiveReadResult> {
  if (options.isPeerCaller) {
    return unavailable(params.dispatchId, 'forbidden')
  }
  runtime.parts.bots.records.assertEnabled()
  const host = options.host ?? runtimeBotPlacedDispatchHost(runtime)
  const placedResult = await resolveBotPlacedDispatch(host, params.botId, params.dispatchId)
  if (placedResult.kind === 'bot_not_found') {
    throw new Error('bot_not_found')
  }
  if (placedResult.kind === 'not_found') {
    return unavailable(params.dispatchId, 'not_found_or_expired')
  }
  if (placedResult.kind === 'chat_deleted') {
    return unavailable(params.dispatchId, 'chat_deleted')
  }

  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dispatch = db.dispatches.getDispatchContextById(params.dispatchId)
  if (!dispatch) {
    return readRemoteOwnedWorkerArchive(runtime, placedResult.dispatch, params)
  }
  const worker = db.workerDispatches.getWorkerDispatch(params.dispatchId)
  const attempt = buildAttempt(placedResult.dispatch, dispatch, worker)

  if (worker?.state === 'failed' && !failedWorkerStartHasOutput(db, worker, dispatch)) {
    return unavailable(params.dispatchId, 'never_started', attempt)
  }

  const readCommon = {
    dispatchId: params.dispatchId,
    workerState: attempt.workerState,
    source: params.source,
    cursor: params.cursor,
    limit: params.limit
  }

  try {
    const federated = db.federatedDispatches.getFederatedDispatch(params.dispatchId)
    if (federated) {
      const originHostId = toRuntimeExecutionHostId(federated.environment_id)
      if (params.expectedHostId && params.expectedHostId !== originHostId) {
        return unavailable(params.dispatchId, 'host_mismatch', attempt)
      }
      const server = await resolvePinnedFederatedServer(runtime, federated)
      const remote = await readFederatedWorkerArchiveOnly({
        runtime,
        server,
        peerFingerprint: federated.peer_fingerprint,
        remoteRuntimeEpoch: federated.remote_runtime_epoch ?? undefined,
        ...readCommon
      })
      return mapWorkerReadToBotArchiveResult(attempt, remote, {
        fromCursor: params.cursor !== undefined
      })
    }

    if (params.expectedHostId && params.expectedHostId !== LOCAL_EXECUTION_HOST_ID) {
      return unavailable(params.dispatchId, 'host_mismatch', attempt)
    }

    const fromCursor = params.cursor !== undefined
    const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId)
    // A follow-up may now own the terminal; keep prior-owner reads strictly on this dispatch's frozen archive.
    const priorResource = !resource
      ? db.workerTerminals.getWorkerTerminalResourceFormerlyOwnedBy(params.dispatchId)
      : undefined
    await assertWorkerArchiveNotDeleted(runtime, db, params.dispatchId, {
      dispatch,
      ...(resource ? { resource } : {})
    })
    if (resource && ['releasing', 'unknown', 'released'].includes(resource.release_state)) {
      const result = await readReleasingOrReleasedWorkerOutput({
        runtime,
        db,
        resource,
        ...readCommon
      })
      return mapWorkerReadToBotArchiveResult(attempt, result, { fromCursor })
    }

    const isSettled = worker
      ? WORKER_SETTLED_STATE_SET.has(worker.state)
      : SETTLED_DISPATCH_CONTEXT_STATUSES.has(dispatch.status)
    if (!resource && priorResource) {
      const archive = db.terminalArchives.getWorkerTerminalArchive(params.dispatchId)
      if (!archive || isWorkerOutputReference(archive)) {
        return unavailable(params.dispatchId, 'no_archive', attempt)
      }
      const result = await readArchivedWorkerOutput({
        db,
        resource: priorResource,
        ...readCommon,
        prefetchedArchive: archive,
        liveness: 'exited'
      })
      return mapWorkerReadToBotArchiveResult(attempt, result, { fromCursor })
    }

    if (resource && isSettled) {
      const observation = await inspectWorkerTerminal(runtime, db, params.dispatchId)
      if (
        (!observation.exact && observation.status === 'missing') ||
        (observation.exact && observation.status === 'exited')
      ) {
        const result = await readSettledMissingWorkerOutput({ db, resource, ...readCommon })
        return result
          ? mapWorkerReadToBotArchiveResult(attempt, result, { fromCursor })
          : unavailable(params.dispatchId, 'no_archive', attempt)
      }
      return observation.exact
        ? unavailable(params.dispatchId, 'still_active', attempt)
        : unavailable(params.dispatchId, 'identity_changed', attempt)
    }

    return isSettled
      ? unavailable(params.dispatchId, 'no_archive', attempt)
      : unavailable(params.dispatchId, 'still_active', attempt)
  } catch (error) {
    return mapArchiveError(params.dispatchId, error, attempt)
  }
}

export const BOT_WORKER_ARCHIVE_READ_RPC_METHOD = defineMethod({
  name: BOT_WORKER_ARCHIVE_READ_METHOD,
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotWorkerArchiveRead,
  handler: (params, context: RpcContext): Promise<BotWorkerArchiveReadResult> =>
    readBotWorkerArchive(context.runtime, params, {
      // Matches bots.work.list: phones, teammates, and peer Runs are refused; owner runtime-paired desktops stay allowed.
      isPeerCaller:
        context.orchestrationCaller?.kind === 'peer' ||
        context.callerScope?.kind === 'bot-share' ||
        context.callerScope?.kind === 'mobile'
    })
})
