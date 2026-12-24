import {
  WorktreeCreateIdempotencyLedger,
  pairedDeviceMutationScope
} from '../../workspaces/creation/worktree-create-idempotency'

const ledgers = new WeakMap<object, WorktreeCreateIdempotencyLedger>()

/** Runs a client's write once per `clientMutationId`; asking again joins it or returns its answer. */
export function runReplayableWrite<T>(
  operation: string,
  params: { clientMutationId?: string; clientMutationReplayOnly?: boolean },
  context: { runtime: object; pairedDeviceId?: string },
  run: () => Promise<T>
): Promise<T> {
  const { clientMutationId, clientMutationReplayOnly, ...payload } = params
  let ledger = ledgers.get(context.runtime)
  if (!ledger) {
    ledger = new WorktreeCreateIdempotencyLedger()
    ledgers.set(context.runtime, ledger)
  }
  return ledger.run(
    {
      scope: pairedDeviceMutationScope(operation, context.pairedDeviceId),
      clientMutationId,
      payload,
      replayOnly: clientMutationReplayOnly === true,
      operation
    },
    run
  )
}
