import { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { OrchestrationError } from '../../orchestration-error'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import {
  noteRemoteRunLinkMove,
  restoreRemoteRunLinkPosition,
  rewindRemoteRunLink,
  skipRemoteRunLinkItem
} from '../../db/remote-owned/remote-run-link-reimport'
import { remoteServerName } from './remote-owned-reads'
import { explainRemoteServerFailure } from './remote-server-unreachable'

const REPLAY_TIMEOUT_MS = 15_000

const Replayed = lazyZodSchema(() => z.object({ replayed: z.number().int().nonnegative() }))

type ReimportRuntime = Pick<
  OrcaRuntimeService,
  | 'getOrchestrationDb'
  | 'resolveOrchestrationWorkerServer'
  | 'callOrchestrationWorkerServer'
  | 'ensureOrchestrationPeerMailRelay'
>

/**
 * worker-reimport: moves a remote worker's Run queue on by hand. `skip` passes over items this
 * Orca cannot import; otherwise its server sends the queue again after `from` (default: what was
 * imported here), for items it counts as delivered that never landed here. Both are recorded in
 * the Run's mailbox.
 */
export async function reimportRemoteWorkerQueue(
  runtime: ReimportRuntime,
  params: { dispatch: string; skip?: number; from?: number; through?: number }
) {
  const db = runtime.getOrchestrationDb()
  const record = getRemoteDispatch(db, params.dispatch)
  if (!record) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Dispatch ${params.dispatch} is not a worker a paired server runs for this Orca.`
    )
  }
  const link = getRemoteRunLink(db, record.conversation_id)
  const server = await remoteServerName(runtime, record.environment_id, link?.server_name)
  const base = { dispatchId: record.dispatch_id, runId: record.run_id, server }
  if (params.skip !== undefined) {
    const move = skipRemoteRunLinkItem(db, record.conversation_id, params.skip, server)
    runtime.ensureOrchestrationPeerMailRelay(record.environment_id)
    return {
      ...base,
      skipped: { from: move.previousSequence + 1, through: move.sequence },
      clearedError: move.clearedError
    }
  }
  const move = rewindRemoteRunLink(db, record.conversation_id, params.from)
  const call = {
    conversationId: record.conversation_id,
    afterSequence: move.sequence,
    ...(params.through === undefined ? {} : { throughSequence: params.through })
  }
  let replayed: number
  try {
    replayed = Replayed.parse(
      await runtime.callOrchestrationWorkerServer(
        record.environment_id,
        'orchestration.peerMailReplay',
        call,
        REPLAY_TIMEOUT_MS
      )
    ).replayed
  } catch (error) {
    restoreRemoteRunLinkPosition(db, move)
    throw explainRemoteServerFailure(error, {
      server,
      method: 'orchestration.peerMailReplay',
      params: call,
      dispatchId: record.dispatch_id
    })
  }
  const items =
    params.through === undefined
      ? `after ${move.sequence}`
      : `${move.sequence + 1} to ${params.through}`
  noteRemoteRunLinkMove(db, move, server, {
    subject: `Re-importing this Run's queue from ${server}`,
    body: `Items ${items} of this Run's queue from ${server} were asked for again by orca orchestration worker-reimport; ${replayed} of them come again.`
  })
  runtime.ensureOrchestrationPeerMailRelay(record.environment_id)
  return {
    ...base,
    replayed: {
      after: move.sequence,
      through: params.through ?? null,
      items: replayed
    },
    clearedError: move.clearedError
  }
}
