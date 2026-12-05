import { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { OrchestrationError } from '../../orchestration-error'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import {
  noteRemoteRunLinkMove,
  restoreRemoteRunLinkError,
  restoreRemoteRunLinkPosition,
  rewindRemoteRunLink,
  skipRemoteRunLinkItem
} from '../../db/remote-owned/remote-run-link-reimport'
import { remoteServerName } from './remote-owned-reads'
import { behindRemoteReplayFence } from './remote-owned-replay-fence'
import { explainRemoteServerFailure, isRemoteServerUnreachable } from './remote-server-unreachable'
import { RemoteServerAnswerError } from '../federation-send-interrupt-capability'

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
  const { move, replayed } = await behindRemoteReplayFence(record.environment_id, async () => {
    const rewound = rewindRemoteRunLink(db, record.conversation_id, params.from)
    const call = {
      conversationId: record.conversation_id,
      afterSequence: rewound.sequence,
      ...(params.through === undefined ? {} : { throughSequence: params.through })
    }
    let answer: unknown
    try {
      answer = await runtime.callOrchestrationWorkerServer(
        record.environment_id,
        'orchestration.peerMailReplay',
        call,
        REPLAY_TIMEOUT_MS
      )
    } catch (error) {
      // Only the server's own refusal proves nothing was sent again; with no clear answer the
      // rewound position stands, since importing an item again is safe and losing one is not.
      if (serverRefused(error)) {
        restoreRemoteRunLinkPosition(db, rewound)
      } else if (rewound.clearedError !== null) {
        restoreRemoteRunLinkError(db, rewound)
      }
      throw explainRemoteServerFailure(error, {
        server,
        method: 'orchestration.peerMailReplay',
        params: call,
        dispatchId: record.dispatch_id
      })
    }
    return { move: rewound, replayed: Replayed.parse(answer).replayed }
  })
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

function serverRefused(error: unknown): boolean {
  return (
    error instanceof RemoteServerAnswerError &&
    error.code !== 'operation_unknown' &&
    !isRemoteServerUnreachable(error)
  )
}
