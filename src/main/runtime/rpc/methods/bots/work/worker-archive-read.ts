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
  runtimeBotChatTreeHost,
  type BotChatTreeHost
} from '../../../../../bots/chat-tree/bot-chat-tree-host'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { resolvePinnedFederatedServer } from '../../../../orchestration/legacy-remote-home/pinned-federated-server'
import { readFederatedWorkerOutput } from '../../../../orchestration/legacy-remote-home/federated-worker-read'
import { WORKER_SETTLED_STATE_SET } from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { failedWorkerStartHasOutput } from '../../../../orchestration/workers/turn-stops/failed-worker-start-report'
import type {
  DispatchContextRow,
  WorkerDispatchRow
} from '../../../../orchestration/db/orchestration-records'
import { inspectWorkerTerminal } from '../../orchestration/worker/observation/worker-observation'
import {
  readReleasingOrReleasedWorkerOutput,
  readSettledMissingWorkerOutput
} from '../../orchestration/worker/output/worker-archive-read'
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
  runtime.bots.assertEnabled()
  const host = options.host ?? runtimeBotChatTreeHost(runtime)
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

  const db = runtime.getOrchestrationDb()
  const dispatch = db.dispatches.getDispatchContextById(params.dispatchId)
  if (!dispatch) {
    return unavailable(params.dispatchId, 'not_found_or_expired')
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
      const server = await resolvePinnedFederatedServer(runtime, federated)
      const remote = await readFederatedWorkerOutput({
        runtime,
        db,
        server,
        federated,
        ...readCommon
      })
      return mapWorkerReadToBotArchiveResult(attempt, remote)
    }

    const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId)
    if (resource && ['releasing', 'unknown', 'released'].includes(resource.release_state)) {
      const result = await readReleasingOrReleasedWorkerOutput({
        runtime,
        db,
        resource,
        ...readCommon
      })
      return mapWorkerReadToBotArchiveResult(attempt, result)
    }

    if (resource && WORKER_SETTLED_STATE_SET.has(attempt.workerState)) {
      const observation = await inspectWorkerTerminal(runtime, db, params.dispatchId)
      if (!observation.exact && observation.status === 'missing') {
        const result = await readSettledMissingWorkerOutput({ db, resource, ...readCommon })
        return result
          ? mapWorkerReadToBotArchiveResult(attempt, result)
          : unavailable(params.dispatchId, 'no_archive', attempt)
      }
      return observation.exact
        ? unavailable(params.dispatchId, 'still_active', attempt)
        : unavailable(params.dispatchId, 'identity_changed', attempt)
    }

    if (WORKER_SETTLED_STATE_SET.has(attempt.workerState)) {
      return unavailable(params.dispatchId, 'no_archive', attempt)
    }
    return unavailable(params.dispatchId, 'still_active', attempt)
  } catch (error) {
    if (error instanceof OrchestrationError) {
      return unavailable(
        params.dispatchId,
        classifyBotWorkerArchiveError(error.code, error.message),
        attempt
      )
    }
    return unavailable(params.dispatchId, 'unavailable', attempt)
  }
}

export const BOT_WORKER_ARCHIVE_READ_RPC_METHOD = defineMethod({
  name: BOT_WORKER_ARCHIVE_READ_METHOD,
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotWorkerArchiveRead,
  handler: (params, context: RpcContext): Promise<BotWorkerArchiveReadResult> =>
    readBotWorkerArchive(context.runtime, params, {
      isPeerCaller: context.orchestrationCaller?.kind === 'peer'
    })
})
