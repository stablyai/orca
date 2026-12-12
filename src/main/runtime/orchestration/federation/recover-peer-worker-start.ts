import { z } from 'zod'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  ORCHESTRATION_PEER_WORKER_START_REPLAY_CAPABILITY,
  ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import type {
  RuntimeOrchestrationEnvelope,
  RuntimeRequestGuard
} from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationEnvironmentTransport } from './environment-transport'

const REPLAY_BUDGET_MS = 5_000
const ReplayedStart = lazyZodSchema(() =>
  z.object({
    taskId: z.string(),
    dispatchId: z.string().min(1),
    state: z.string().min(1),
    mutation: z.object({ replayed: z.literal(true), requestId: z.string() })
  })
)

export function callWithPeerWorkerStartRecovery(
  transport: OrchestrationEnvironmentTransport,
  ...call: Parameters<OrchestrationEnvironmentTransport['call']>
) {
  const response = transport.call(...call)
  const [selector, method, params, , envelope, expectedEnvironmentPairingRevision, send] = call
  const expectedRuntimeId = send?.expectedRuntimeId
  const prepareGuard = send?.prepareGuard
  if (
    method !== 'orchestration.workerStart' ||
    !envelope?.orchestrationPeerRun ||
    !envelope.orchestrationRequestId ||
    !expectedRuntimeId ||
    !prepareGuard
  ) {
    return response
  }
  return response.catch((error: unknown) =>
    recoverPeerWorkerStart(error, {
      transport,
      selector,
      params,
      envelope,
      expectedRuntimeId,
      expectedEnvironmentPairingRevision,
      prepareGuard
    })
  )
}

/** A lost reply can only be replaced by the exact receipt from the same runtime incarnation. */
async function recoverPeerWorkerStart(
  error: unknown,
  args: {
    transport: OrchestrationEnvironmentTransport
    selector: string
    params: unknown
    envelope: RuntimeOrchestrationEnvelope
    expectedRuntimeId: string
    expectedEnvironmentPairingRevision?: number
    prepareGuard: RuntimeRequestGuard
  }
) {
  const {
    transport,
    selector,
    params,
    envelope,
    expectedRuntimeId,
    expectedEnvironmentPairingRevision,
    prepareGuard
  } = args
  if (
    !(error instanceof RemoteRuntimeClientError) ||
    error.code !== 'remote_runtime_unavailable' ||
    error.pairingStage !== 'runtime' ||
    (error.data &&
      typeof error.data === 'object' &&
      (('requestSent' in error.data && error.data.requestSent === false) ||
        ('effectsApplied' in error.data && error.data.effectsApplied === false))) ||
    !params ||
    typeof params !== 'object' ||
    !('adoptTaskId' in params) ||
    typeof params.adoptTaskId !== 'string'
  ) {
    throw error
  }
  const controller = new AbortController()
  const { signal } = controller
  const recover = async () => {
    const status = await transport.call(
      selector,
      'status.get',
      undefined,
      REPLAY_BUDGET_MS,
      undefined,
      expectedEnvironmentPairingRevision,
      { observeOnly: true, signal }
    )
    if (
      !status.ok ||
      status._meta.runtimeId !== expectedRuntimeId ||
      !status.result ||
      typeof status.result !== 'object' ||
      !('capabilities' in status.result) ||
      !Array.isArray(status.result.capabilities) ||
      !status.result.capabilities.includes(ORCHESTRATION_PEER_WORKER_START_REPLAY_CAPABILITY) ||
      signal.aborted
    ) {
      return null
    }
    const response = await transport.call(
      selector,
      'orchestration.workerStart',
      params,
      REPLAY_BUDGET_MS,
      { ...envelope, orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION },
      expectedEnvironmentPairingRevision,
      { expectedRuntimeId, prepareGuard, signal }
    )
    if (!response.ok || response._meta.runtimeId !== expectedRuntimeId) {
      return null
    }
    const receipt = ReplayedStart.safeParse(response.result)
    return receipt.success &&
      receipt.data.taskId === params.adoptTaskId &&
      receipt.data.mutation.requestId === envelope.orchestrationRequestId
      ? response
      : null
  }
  try {
    const response = await withTimeout(recover(), REPLAY_BUDGET_MS, null)
    if (response) {
      return response
    }
    // A refusal to replay says nothing about the first send; settle its original failure.
    throw error
  } finally {
    controller.abort()
  }
}
