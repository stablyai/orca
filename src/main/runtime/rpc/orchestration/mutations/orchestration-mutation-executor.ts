import {
  isDurableMutation,
  isTerminalPromptMutation
} from '../../../../../shared/orchestration/orchestration-rpc-contract'
import {
  beginAtomicWorkerReceipt,
  openMutationReceiptAccess
} from './orchestration-mutation-admission'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  isReplayOnlyRequest,
  retryNotReplayable
} from '../../../orchestration/db/mutation-receipts/replay-only-request'
import type { RpcRequest } from '../../core'
import { isTerminalSendRefusedBeforeWake } from '../../methods/terminal/terminal-send-pre-wake-refusal'
import { markEffectFreeRefusal } from '../../responses/effect-free-refusal'
import {
  attachMutationReceipt,
  CHECKPOINT_RESUMED_METHODS,
  EFFECT_FREE_WORKER_DONE_CHECKPOINT,
  getPendingWorkerStartRecovery,
  hashCanonical,
  isResumablePendingWorkerDone,
  markReplayedPromptIncarnationReplaced,
  readMutationReplayNudge,
  readPromptBasePayloadHash,
  readPendingCheckpoint,
  readPromptBindingPayloadHash,
  readTerminalPromptBindingHash,
  replayStableCallerParams,
  shouldObserveCompletedMutation,
  stripMutationReplayNudge
} from './orchestration-mutation-receipt'

export type DurableMutationInvocation = {
  identity: {
    callerFingerprint: string
    requestId: string
    method: string
    payloadHash: string
  }
  recordReceipt: (receipt: unknown) => void
  /** Saves what the effect will use on the pending row, before the effect, so recovery reuses it. */
  checkpointReceipt: (checkpoint: unknown) => void
  markWorkerDoneEffectFree: () => void
  markEffectPossible: () => void
  replayedReceipt?: unknown
  /** A restart's pending row's checkpoint: the effect resumes with it rather than minting anew. */
  pendingCheckpoint?: unknown
}

/** Mutations whose pending receipt a restart re-enters, so a stop or cancel still finishes rather
 *  than answering operation_unknown: each re-runs its ordinary owner, which is safe to repeat. */
const RESUMABLE_PENDING_METHODS: ReadonlySet<string> = new Set([
  'orchestration.workerRelease',
  'orchestration.workerStop',
  'orchestration.peerRunCancel'
])

type InFlightMutation = {
  method: string
  payloadHash: string
  promise: Promise<unknown>
}

export class OrchestrationMutationExecutor {
  private readonly inFlight = new Map<string, InFlightMutation>()

  constructor(private readonly runtime: OrcaRuntimeService) {}

  async run(
    request: RpcRequest,
    params: unknown,
    invoke: (mutation?: DurableMutationInvocation) => unknown,
    callerFingerprintOverride?: string,
    /** The resolved caller; its identity joins the payload so another caller cannot replay it. */
    caller?: OrchestrationEntryCaller
  ): Promise<unknown> {
    const { orchestrationRequestId: requestId, method } = request
    // A retry after a possibly delivered timeout must replay or join; absence may mean eviction.
    const requireExisting = isReplayOnlyRequest(request)
    if (!requestId || !isDurableMutation(request.method, params)) {
      if (requireExisting) {
        throw retryNotReplayable(requestId, 'route_keeps_no_receipt')
      }
      return await invoke()
    }
    const { db, callerFingerprint } = await openMutationReceiptAccess(
      this.runtime,
      request.method,
      params,
      requestId,
      requireExisting,
      callerFingerprintOverride
    )
    const stableParams = replayStableCallerParams(this.runtime, params, caller, request.method)
    const basePayloadHash = hashCanonical({ method: request.method, params: stableParams })
    const key = `${callerFingerprint}:${requestId}`
    const isPromptMutation = isTerminalPromptMutation(request.method, params)
    const existingPromptReceipt = isPromptMutation
      ? db.mutationReceipts.getMutationReceipt(callerFingerprint, requestId)
      : undefined
    let newPromptBindingHash: string | null = null
    if (isPromptMutation && !existingPromptReceipt) {
      try {
        // Input the handler always refuses keeps no receipt, so nothing binds to (or wakes) a slept agent; a replay gets the same refusal.
        if (await isTerminalSendRefusedBeforeWake(params)) {
          return await invoke()
        }
        // A slept agent resumes in place first, so the prompt binds to its woken process.
        await this.runtime.parts.resume.wakeSleptAgentHandle(
          (params as { terminal: string }).terminal,
          {}
        )
        newPromptBindingHash = hashCanonical(
          this.runtime.getTerminalPromptRequestBinding((params as { terminal: string }).terminal)
        )
      } catch (error) {
        // Nothing before the receipt begins can reach the terminal.
        throw markEffectFreeRefusal(error)
      }
    }
    if (
      existingPromptReceipt &&
      (existingPromptReceipt.method !== method ||
        readPromptBasePayloadHash(existingPromptReceipt.payload_hash) !== basePayloadHash)
    ) {
      throw new OrchestrationError(
        'request_mismatch',
        `Mutation request ${requestId} was already used with different input.`,
        { effectsApplied: false }
      )
    }
    const recordedPromptBindingHash = existingPromptReceipt
      ? readPromptBindingPayloadHash(existingPromptReceipt.payload_hash)
      : null
    // Recheck binding on every replay, not just wait-submit: observations apply only to the original terminal incarnation.
    const promptBindingChanged =
      recordedPromptBindingHash !== null &&
      recordedPromptBindingHash !==
        readTerminalPromptBindingHash(this.runtime, (params as { terminal: string }).terminal)
    const payloadHash = existingPromptReceipt
      ? existingPromptReceipt.payload_hash
      : newPromptBindingHash !== null
        ? `${basePayloadHash}:${newPromptBindingHash}`
        : basePayloadHash
    const identity = { callerFingerprint, requestId, method, payloadHash }
    const replayReceipt = (result: unknown) =>
      attachMutationReceipt(stripMutationReplayNudge(result), requestId, true)
    const complete = (result: unknown, replayed: boolean, expectedReceipt?: string | null) => {
      const receipted = attachMutationReceipt(result, requestId, replayed)
      const receipt = JSON.stringify(receipted)
      if (
        receipt !== expectedReceipt ||
        method !== 'orchestration.send' ||
        !readMutationReplayNudge(result)
      ) {
        db.mutationReceipts.completeMutationReceipt({ ...identity, receipt, expectedReceipt })
      }
      return { publicReceipt: stripMutationReplayNudge(receipted), storedReceipt: receipt }
    }
    const atomicWorkerAcceptance =
      method === 'orchestration.workerStart' || method === 'orchestration.federationAttachStart'
    // Worker topology validation precedes durable acceptance; join identical in-process attempts before that boundary.
    const starting = atomicWorkerAcceptance ? this.inFlight.get(key) : undefined
    if (starting) {
      if (starting.method !== method || starting.payloadHash !== payloadHash) {
        throw new OrchestrationError(
          'request_mismatch',
          `Mutation request ${requestId} was already used with different input.`
        )
      }
      return replayReceipt(await starting.promise)
    }
    const begun = existingPromptReceipt
      ? { disposition: existingPromptReceipt.state, row: existingPromptReceipt }
      : atomicWorkerAcceptance
        ? beginAtomicWorkerReceipt(db, identity, requireExisting)
        : db.mutationReceipts.beginMutationReceipt(identity, { requireExisting })
    const pending = begun.disposition === 'pending'
    // A checkpointed send re-enters under the chat's own operation ID, which the chat dedupes.
    const pendingCheckpoint =
      pending && CHECKPOINT_RESUMED_METHODS.has(method)
        ? readPendingCheckpoint(begun.row.receipt)
        : undefined
    const resumedPendingMutation =
      pending &&
      (RESUMABLE_PENDING_METHODS.has(method) ||
        isResumablePendingWorkerDone(method, params, begun.row.receipt) ||
        pendingCheckpoint !== undefined)

    const running = this.inFlight.get(key)
    if (running && begun.disposition !== 'started') {
      return replayReceipt(await running.promise)
    }
    if (begun.disposition === 'completed') {
      const receipt = JSON.parse(begun.row.receipt ?? 'null')
      // A refused ask that reconciled earlier questions must stay a refusal when the reader returns.
      if (method === 'orchestration.ask' && receipt?.refusal?.code === 'recipient_unreachable') {
        throw new OrchestrationError(receipt.refusal.code, receipt.refusal.message)
      }
      if (promptBindingChanged) {
        return replayReceipt(markReplayedPromptIncarnationReplaced(receipt))
      }
      if (!shouldObserveCompletedMutation(method, params, receipt)) {
        return replayReceipt(receipt)
      }
      let stored = begun.row.receipt
      const replayObservation = Promise.resolve().then(() =>
        invoke({
          identity,
          recordReceipt: (result) => {
            stored = complete(result, true, stored).storedReceipt
          },
          checkpointReceipt: () => undefined,
          markWorkerDoneEffectFree: () => undefined,
          markEffectPossible: () => undefined,
          replayedReceipt: receipt
        })
      )
      this.inFlight.set(key, { method, payloadHash, promise: replayObservation })
      try {
        return complete(await replayObservation, true, stored).publicReceipt
      } catch {
        // Observation-only replay cannot reopen an already-durable mutation for retry or resend.
        return replayReceipt(receipt)
      } finally {
        if (this.inFlight.get(key)?.promise === replayObservation) {
          this.inFlight.delete(key)
        }
      }
    }
    if (pending) {
      if (isTerminalPromptMutation(method, params)) {
        throw new OrchestrationError(
          'operation_unknown',
          `Terminal prompt ${requestId} may have reached its exact terminal incarnation before restart. It will not be sent again.`,
          { requestId }
        )
      }
      if (!resumedPendingMutation) {
        const recovery = getPendingWorkerStartRecovery(method, begun.row.receipt)
        throw new OrchestrationError(
          'operation_unknown',
          recovery
            ? `Worker start ${requestId} was accepted as Dispatch ${recovery.dispatchId} before restart. Inspect that Dispatch; do not start another worker.`
            : `Mutation ${requestId} may have been accepted before restart. Retry inspection or recovery with the same request ID.`,
          recovery
            ? {
                requestId,
                dispatchId: recovery.dispatchId,
                recoveryCommand: `orca orchestration worker-show --dispatch ${recovery.dispatchId} --json`
              }
            : { requestId }
        )
      }
    }

    let recordedResult: (ReturnType<typeof complete> & { value: unknown }) | undefined
    const recordReceipt = (result: unknown): void => {
      recordedResult = {
        ...complete(result, resumedPendingMutation, recordedResult?.storedReceipt),
        value: result
      }
      // Keep completed receipts when post-commit notification fails; retries replay the durable effect.
      effectPossible = true
    }
    // A resumed checkpoint may already have been applied before the restart.
    let effectPossible = pendingCheckpoint !== undefined
    const saveCheckpoint = (receipt: string): void => {
      db.mutationReceipts.checkpointPendingMutationReceipt({ ...identity, receipt })
    }
    const active = Promise.resolve().then(() =>
      invoke({
        identity,
        recordReceipt,
        checkpointReceipt: (checkpoint) => saveCheckpoint(JSON.stringify(checkpoint)),
        ...(pendingCheckpoint !== undefined ? { pendingCheckpoint } : {}),
        markWorkerDoneEffectFree: () => saveCheckpoint(EFFECT_FREE_WORKER_DONE_CHECKPOINT),
        markEffectPossible: () => {
          effectPossible = true
        }
      })
    )
    this.inFlight.set(key, { method, payloadHash, promise: active })
    try {
      const result = await active
      if (recordedResult && Object.is(recordedResult.value, result)) {
        return recordedResult.publicReceipt
      }
      return complete(result, resumedPendingMutation, recordedResult?.storedReceipt).publicReceipt
    } catch (error) {
      if (
        // A refusal can roll back after recording. The delete only matches a still-pending row.
        (!recordedResult || method === 'orchestration.ask') &&
        (!(isPromptMutation || CHECKPOINT_RESUMED_METHODS.has(method)) || !effectPossible) &&
        !(error instanceof OrchestrationError && error.code === 'operation_unknown')
      ) {
        db.mutationReceipts.discardPendingMutationReceipt(callerFingerprint, requestId)
        // A prompt that kept no receipt was refused before any byte could reach its terminal.
        throw isPromptMutation ? markEffectFreeRefusal(error) : error
      }
      throw error
    } finally {
      if (this.inFlight.get(key)?.promise === active) {
        this.inFlight.delete(key)
      }
    }
  }

  getLocalAuthenticatedCallerFingerprint(): string {
    const { mutationReceipts } = this.runtime.getOrchestrationDbForReceipts()
    return mutationReceipts.getOrCreateLocalMutationCallerFingerprint()
  }
}

const executorsByRuntime = new WeakMap<OrcaRuntimeService, OrchestrationMutationExecutor>()

export function getOrchestrationMutationExecutor(
  runtime: OrcaRuntimeService
): OrchestrationMutationExecutor {
  const existing = executorsByRuntime.get(runtime)
  if (existing) {
    return existing
  }
  const executor = new OrchestrationMutationExecutor(runtime)
  executorsByRuntime.set(runtime, executor)
  return executor
}
