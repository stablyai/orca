import { workerLifecycleMutationRequest } from './worker-lifecycle-request'
import { randomUUID } from 'node:crypto'
import {
  workerLifecycleInput,
  type WorkerLifecycleInput,
  type WorkerLifecycleOperation
} from './worker-lifecycle-input'
import { workerLifecycleBidirectionalResult } from './worker-lifecycle-bidirectional-result'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { parseWorkerTerminalHostScope } from '../../../../shared/orchestration/workers/worker-terminal-host-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { exposeUtcTimestamp } from '../../orchestration/db/utc-timestamp'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { RpcRequest } from '../core'
import type { RpcCallerScope } from '../callers/rpc-caller-scope'
import { createWorkerLifecycleAdmission } from '../callers/worker-lifecycle-admission'
import { hashCanonical } from '../orchestration/mutations/orchestration-mutation-receipt'

const MAX_AGE_MS = 8 * 60 * 60 * 1_000
const RECEIPT_AGE_MS = 120_000
const MAX_SEEN = 256
export type WorkerLifecycleHostBinding = Readonly<{
  taskId: string
  dispatchId: string
  runId: string
  terminalHandle: string
  paneKey: string
  processIncarnation: string
  runtimeEpoch: string
}>

export type PreparedWorkerLifecycleRequest = Readonly<{
  request: RpcRequest
  scope: RpcCallerScope
}>

type BindingSnapshot = {
  resourceId: string
  runGeneration: number
  dispatchGeneration: number
  completedAt: string | null
  completed: boolean
}

/** Host-only custody: neither an MCP argument nor possession of a Dispatch ID can create a grant. */
export function createWorkerLifecycleGrant(
  runtime: OrcaRuntimeService,
  hostBinding: WorkerLifecycleHostBinding,
  options: {
    assertNativeAuthenticated?: () => void
    assertNativeActive: () => void
    now?: () => number
  }
) {
  const binding = Object.freeze({ ...hostBinding })
  const now = options.now ?? Date.now
  const startedAt = now()
  const fingerprint = `worker-lifecycle:${binding.runtimeEpoch}:${randomUUID()}`
  const seen = new Map<string, { digest: string; operation: WorkerLifecycleOperation }>()
  let lastHeartbeat: number | undefined
  let lastNow = startedAt
  let receiptUntil: number | undefined
  let revoked = false

  const fail = (): never => {
    revoked = true
    throw new OrchestrationError('forbidden', 'Worker lifecycle grant is no longer active.')
  }

  const readBinding = (): BindingSnapshot => {
    const db = runtime.getOrchestrationDb()
    const dispatch = db.getDispatchContextById(binding.dispatchId)
    const worker = db.getWorkerDispatch(binding.dispatchId)
    const run = db.getRun(binding.runId)
    const task = db.getTask(binding.taskId)
    const resource = db.getWorkerTerminalResourceByOwner(binding.dispatchId)
    if (
      runtime.getRuntimeId() !== binding.runtimeEpoch ||
      !dispatch ||
      !worker ||
      !run ||
      !task ||
      !resource ||
      dispatch.task_id !== binding.taskId ||
      dispatch.run_id !== binding.runId ||
      task.run_id !== binding.runId ||
      run.legacy !== 0 ||
      run.home_database !== 'this_database' ||
      dispatch.contract_version !== ORCHESTRATION_CONTRACT_VERSION ||
      dispatch.assignee_handle !== binding.terminalHandle ||
      dispatch.assignee_orca_session_id !== null ||
      parseWorkerTerminalHostScope(dispatch.host_scope)?.kind !== 'local' ||
      worker.runtime_epoch !== binding.runtimeEpoch ||
      worker.agent_terminal_handle !== binding.terminalHandle ||
      runtime.getTerminalPaneKey(binding.terminalHandle) !== binding.paneKey ||
      runtime.getTerminalProcessIncarnation(binding.terminalHandle) !==
        binding.processIncarnation ||
      !db.isDispatchProcessCurrent({
        dispatchId: binding.dispatchId,
        paneKey: binding.paneKey,
        processIncarnation: binding.processIncarnation
      }) ||
      db.getLatestDispatchForTerminal(binding.terminalHandle, binding.paneKey)?.id !==
        binding.dispatchId ||
      db.getFederatedDispatch(binding.dispatchId) ||
      db.findActiveRemoteAttachmentForPane(binding.paneKey) ||
      resource.origin_dispatch_id !== binding.dispatchId ||
      resource.owner_dispatch_id !== binding.dispatchId ||
      resource.ownership_state !== 'owned' ||
      resource.release_state !== 'not_requested' ||
      resource.terminal_handle !== binding.terminalHandle ||
      resource.pane_key !== binding.paneKey ||
      resource.process_incarnation !== binding.processIncarnation ||
      resource.endpoint_id !== binding.runtimeEpoch ||
      resource.endpoint_incarnation !== binding.processIncarnation ||
      parseWorkerTerminalHostScope(resource.host_scope)?.kind !== 'local'
    ) {
      return fail()
    }
    const completed =
      (dispatch.status === 'completed' &&
        worker.state === 'succeeded' &&
        worker.stage === 'settled') ||
      (dispatch.status === 'failed' && worker.state === 'failed' && worker.stage === 'settled')
    if (
      !completed &&
      (!['pending', 'dispatched'].includes(dispatch.status) ||
        !['starting', 'ready'].includes(worker.state) ||
        dispatch.capability_revoked_at !== null ||
        db.getActiveDispatchForIdentity(binding.terminalHandle, binding.paneKey)?.id !==
          binding.dispatchId)
    ) {
      return fail()
    }
    return {
      resourceId: resource.id,
      runGeneration: run.consumer_generation,
      dispatchGeneration: dispatch.consumer_generation,
      completedAt: dispatch.completed_at,
      completed
    }
  }
  const readCurrentBinding = (): BindingSnapshot => {
    try {
      return readBinding()
    } catch {
      return fail()
    }
  }

  const checkNative = (check = options.assertNativeActive): void => {
    try {
      check()
    } catch {
      fail()
    }
  }
  checkNative(options.assertNativeAuthenticated ?? options.assertNativeActive)
  const initial = readCurrentBinding()
  if (!Number.isFinite(startedAt) || initial.completed) {
    fail()
  }

  const assertActive = (operation: WorkerLifecycleInput['operation']): void => {
    const currentTime = now()
    if (
      revoked ||
      !Number.isFinite(currentTime) ||
      currentTime < lastNow ||
      currentTime - startedAt >= MAX_AGE_MS
    ) {
      fail()
    }
    lastNow = currentTime
    checkNative()
    const current = readCurrentBinding()
    if (
      current.resourceId !== initial.resourceId ||
      current.runGeneration !== initial.runGeneration ||
      current.dispatchGeneration !== initial.dispatchGeneration
    ) {
      fail()
    }
    if (current.completed) {
      const completedAt = Date.parse(exposeUtcTimestamp(current.completedAt) ?? '')
      if (!Number.isFinite(completedAt)) {
        fail()
      }
      receiptUntil ??= Math.min(currentTime, completedAt) + RECEIPT_AGE_MS
    } else if (receiptUntil !== undefined) {
      fail()
    }
    if (receiptUntil !== undefined) {
      if (currentTime >= receiptUntil) {
        fail()
      }
      if (operation !== 'receipt') {
        throw new OrchestrationError(
          'forbidden',
          'A completed worker grant permits receipt inspection only.'
        )
      }
    }
  }

  return Object.freeze({
    prepare(input: unknown): PreparedWorkerLifecycleRequest {
      const parsed = workerLifecycleInput.safeParse(input)
      if (!parsed.success) {
        throw new OrchestrationError('invalid_argument', 'Invalid worker lifecycle request.')
      }
      const value = parsed.data
      assertActive(value.operation)
      let requireExisting = false
      let request: RpcRequest
      if (value.operation !== 'receipt') {
        const { id: _id, ...payload } = value
        const digest = hashCanonical(payload)
        const previous = seen.get(value.requestId)
        if (previous !== undefined && previous.digest !== digest) {
          throw new OrchestrationError(
            'request_mismatch',
            'Worker request ID already names different input.'
          )
        }
        if (previous === undefined && seen.size >= MAX_SEEN) {
          throw new OrchestrationError(
            'forbidden',
            'Worker lifecycle request capacity is exhausted.'
          )
        }
        if (previous === undefined && value.operation === 'heartbeat') {
          if (lastHeartbeat !== undefined && now() - lastHeartbeat < 30_000) {
            throw new OrchestrationError(
              'rate_limited',
              'Wait at least 30 seconds between new heartbeats.'
            )
          }
          lastHeartbeat = now()
        }
        if (value.operation === 'ask_resume') {
          const question = runtime.getOrchestrationDb().getQuestion(value.questionId)
          if (question?.dispatch_id !== binding.dispatchId || question.run_id !== binding.runId) {
            throw new OrchestrationError(
              'forbidden',
              'Question does not belong to this worker Dispatch.'
            )
          }
        }
        requireExisting = previous !== undefined
        seen.set(value.requestId, { digest, operation: value.operation })
        request = workerLifecycleMutationRequest(binding, value)
      } else {
        if (!seen.has(value.requestId)) {
          throw new OrchestrationError('forbidden', 'Worker grant does not own this request ID.')
        }
        request = {
          id: value.id,
          authToken: '',
          method: 'orchestration.requestShow',
          params: { request: value.requestId },
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
        }
      }
      const admission = createWorkerLifecycleAdmission({
        request,
        fingerprint,
        requireExisting,
        assertActive: () => {
          assertActive(value.operation)
          if (value.operation === 'ask_resume') {
            const question = runtime.getOrchestrationDb().getQuestion(value.questionId)
            if (question?.dispatch_id !== binding.dispatchId || question.run_id !== binding.runId) {
              fail()
            }
          }
        },
        validateResponse:
          value.operation !== 'worker_done' && value.operation !== 'receipt'
            ? (response) => {
                assertActive(value.operation)
                workerLifecycleBidirectionalResult(value.operation, value.requestId, response)
              }
            : undefined
      })
      return { request, scope: { kind: 'worker-lifecycle', admission } }
    },
    operationForRequest(requestId: string) {
      return seen.get(requestId)?.operation
    },
    assertActive,
    revoke(): void {
      revoked = true
    }
  })
}
