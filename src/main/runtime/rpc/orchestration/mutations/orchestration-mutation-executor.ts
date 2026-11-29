import {
  isDurableMutation,
  isTerminalPromptMutation
} from '../../../../../shared/orchestration/orchestration-rpc-contract'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  isReplayOnlyRequest,
  retryNotReplayable
} from '../../../orchestration/db/mutation-receipts/replay-only-request'
import type { RpcRequest } from '../../core'
import { isTerminalSendRefusedBeforeWake } from '../../methods/terminal/terminal-send-pre-wake-refusal'
import {
  attachMutationReceipt,
  EFFECT_FREE_WORKER_DONE_CHECKPOINT,
  getPendingWorkerStartRecovery,
  hashCanonical,
  isResumablePendingWorkerDone,
  markReplayedPromptIncarnationReplaced,
  readPromptBasePayloadHash,
  readPromptBindingPayloadHash,
  replayStableCallerParams,
  shouldObserveCompletedMutation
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

/** Mutations whose handler checkpoints before its effect; a pending row without one never reached it. */
const CHECKPOINT_RESUMED_METHODS: ReadonlySet<string> = new Set(['agent.send'])

function readPendingCheckpoint(receipt: string | null): unknown {
  if (!receipt) {
    return undefined
  }
  try {
    return JSON.parse(receipt) ?? undefined
  } catch {
    return undefined
  }
}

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
    const requestId = request.orchestrationRequestId
    // A retry after a possibly delivered timeout must replay or join; absence may mean eviction.
    const requireExisting = isReplayOnlyRequest(request)
    if (!requestId || !isDurableMutation(request.method, params)) {
      if (requireExisting) {
        throw retryNotReplayable(requestId, 'route_keeps_no_receipt')
      }
      return await invoke()
    }
    const callerFingerprint =
      callerFingerprintOverride ?? this.getLocalAuthenticatedCallerFingerprint()
    const stableParams = replayStableCallerParams(this.runtime, params, caller, request.method)
    const basePayloadHash = hashCanonical({ method: request.method, params: stableParams })
    const key = `${callerFingerprint}:${requestId}`
    const db = this.runtime.getOrchestrationDb()
    const isPromptMutation = isTerminalPromptMutation(request.method, params)
    const existingPromptReceipt = isPromptMutation
      ? db.getMutationReceipt(callerFingerprint, requestId)
      : undefined
    const refusedBeforeWake =
      isPromptMutation && !existingPromptReceipt && (await isTerminalSendRefusedBeforeWake(params))
    // Input the handler always refuses keeps no receipt, so nothing binds to (or wakes) a slept agent; a replay gets the same refusal.
    if (refusedBeforeWake) {
      return await invoke()
    }
    if (isPromptMutation && !existingPromptReceipt) {
      // A slept agent resumes in place first, so the prompt binds to its woken process.
      await this.runtime.wakeSleptAgentHandle((params as { terminal: string }).terminal, {})
    }
    if (
      existingPromptReceipt &&
      (existingPromptReceipt.method !== request.method ||
        readPromptBasePayloadHash(existingPromptReceipt.payload_hash) !== basePayloadHash)
    ) {
      throw new OrchestrationError(
        'request_mismatch',
        `Mutation request ${requestId} was already used with different input.`
      )
    }
    const recordedPromptBindingHash = existingPromptReceipt
      ? readPromptBindingPayloadHash(existingPromptReceipt.payload_hash)
      : null
    // Recheck binding on every replay, not just wait-submit: observations apply only to the original terminal incarnation.
    const promptBindingChanged =
      recordedPromptBindingHash !== null &&
      recordedPromptBindingHash !==
        this.readTerminalPromptBindingHash((params as { terminal: string }).terminal)
    const payloadHash = existingPromptReceipt
      ? existingPromptReceipt.payload_hash
      : isPromptMutation
        ? `${basePayloadHash}:${hashCanonical(
            this.runtime.getTerminalPromptRequestBinding((params as { terminal: string }).terminal)
          )}`
        : basePayloadHash
    const identity = { callerFingerprint, requestId, method: request.method, payloadHash }
    const atomicWorkerAcceptance =
      request.method === 'orchestration.workerStart' ||
      request.method === 'orchestration.federationAttachStart'
    // Worker topology validation precedes durable acceptance; join identical in-process attempts before that boundary.
    if (atomicWorkerAcceptance) {
      const active = this.inFlight.get(key)
      if (active) {
        if (active.method !== request.method || active.payloadHash !== payloadHash) {
          throw new OrchestrationError(
            'request_mismatch',
            `Mutation request ${requestId} was already used with different input.`
          )
        }
        return attachMutationReceipt(await active.promise, requestId, true)
      }
    }
    const begun = existingPromptReceipt
      ? { disposition: existingPromptReceipt.state, row: existingPromptReceipt }
      : atomicWorkerAcceptance
        ? (() => {
            const row = db.getMutationReceipt(callerFingerprint, requestId)
            if (!row) {
              if (requireExisting) {
                throw retryNotReplayable(requestId, 'receipt_absent')
              }
              return { disposition: 'started' as const }
            }
            if (row.method !== request.method || row.payload_hash !== payloadHash) {
              throw new OrchestrationError(
                'request_mismatch',
                `Mutation request ${requestId} was already used with different input.`
              )
            }
            return { disposition: row.state, row }
          })()
        : db.beginMutationReceipt(identity, { requireExisting })
    const resumedPendingWorkerDone =
      begun.disposition === 'pending' &&
      isResumablePendingWorkerDone(request.method, params, begun.row.receipt)
    // A checkpointed send re-enters under the chat's own operation ID, which the chat dedupes.
    const pendingCheckpoint =
      begun.disposition === 'pending' && CHECKPOINT_RESUMED_METHODS.has(request.method)
        ? readPendingCheckpoint(begun.row.receipt)
        : undefined
    const resumedPendingMutation =
      begun.disposition === 'pending' &&
      (RESUMABLE_PENDING_METHODS.has(request.method) ||
        resumedPendingWorkerDone ||
        pendingCheckpoint !== undefined)

    if (begun.disposition === 'completed') {
      const active = this.inFlight.get(key)
      if (active) {
        return attachMutationReceipt(await active.promise, requestId, true)
      }
      const receipt = JSON.parse(begun.row.receipt ?? 'null')
      if (promptBindingChanged) {
        return attachMutationReceipt(
          markReplayedPromptIncarnationReplaced(receipt),
          requestId,
          true
        )
      }
      if (!shouldObserveCompletedMutation(request.method, params, receipt)) {
        return attachMutationReceipt(receipt, requestId, true)
      }
      const replayObservation = Promise.resolve().then(() =>
        invoke({
          identity,
          recordReceipt: (result) => {
            db.completeMutationReceipt({
              ...identity,
              receipt: JSON.stringify(attachMutationReceipt(result, requestId, true))
            })
          },
          checkpointReceipt: () => undefined,
          markWorkerDoneEffectFree: () => undefined,
          markEffectPossible: () => undefined,
          replayedReceipt: receipt
        })
      )
      this.inFlight.set(key, { method: request.method, payloadHash, promise: replayObservation })
      try {
        const observed = await replayObservation
        const replayed = attachMutationReceipt(observed, requestId, true)
        db.completeMutationReceipt({ ...identity, receipt: JSON.stringify(replayed) })
        return replayed
      } catch {
        // Observation-only replay cannot reopen an already-durable mutation for retry or resend.
        return attachMutationReceipt(receipt, requestId, true)
      } finally {
        this.inFlight.delete(key)
      }
    }
    if (begun.disposition === 'pending') {
      const active = this.inFlight.get(key)
      if (active) {
        return attachMutationReceipt(await active.promise, requestId, true)
      }
      if (isTerminalPromptMutation(request.method, params)) {
        throw new OrchestrationError(
          'operation_unknown',
          `Terminal prompt ${requestId} may have reached its exact terminal incarnation before restart. It will not be sent again.`,
          { requestId }
        )
      }
      if (!resumedPendingMutation) {
        const recovery = getPendingWorkerStartRecovery(request.method, begun.row.receipt)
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

    const recordReceipt = (result: unknown): void => {
      db.completeMutationReceipt({
        ...identity,
        receipt: JSON.stringify(attachMutationReceipt(result, requestId, resumedPendingMutation))
      })
      // Keep completed receipts when post-commit notification fails; retries replay the durable effect.
      effectPossible = true
    }
    let effectPossible = false
    const active = Promise.resolve().then(() =>
      invoke({
        identity,
        recordReceipt,
        checkpointReceipt: (checkpoint) => {
          db.checkpointPendingMutationReceipt({ ...identity, receipt: JSON.stringify(checkpoint) })
        },
        ...(pendingCheckpoint !== undefined ? { pendingCheckpoint } : {}),
        markWorkerDoneEffectFree: () => {
          db.checkpointPendingMutationReceipt({
            ...identity,
            receipt: EFFECT_FREE_WORKER_DONE_CHECKPOINT
          })
        },
        markEffectPossible: () => {
          effectPossible = true
        }
      })
    )
    this.inFlight.set(key, { method: request.method, payloadHash, promise: active })
    try {
      const result = await active
      const receipted = attachMutationReceipt(result, requestId, resumedPendingMutation)
      db.completeMutationReceipt({ ...identity, receipt: JSON.stringify(receipted) })
      return receipted
    } catch (error) {
      if (
        (!(isPromptMutation || CHECKPOINT_RESUMED_METHODS.has(request.method)) ||
          !effectPossible) &&
        !(error instanceof OrchestrationError && error.code === 'operation_unknown')
      ) {
        db.discardPendingMutationReceipt(callerFingerprint, requestId)
      }
      throw error
    } finally {
      this.inFlight.delete(key)
    }
  }

  // Gone or unreadable prompt terminals count as changed bindings.
  private readTerminalPromptBindingHash(handle: string): string | null {
    try {
      return hashCanonical(this.runtime.getTerminalPromptRequestBinding(handle))
    } catch {
      return null
    }
  }

  getLocalAuthenticatedCallerFingerprint(): string {
    return this.runtime.getOrchestrationDb().getOrCreateLocalMutationCallerFingerprint()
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
