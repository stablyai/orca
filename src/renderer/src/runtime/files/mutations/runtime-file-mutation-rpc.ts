import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '../../../web/runtime/client/web-runtime-request-registry'
import { assertFileMutationOwnershipCapability } from '../../../../../shared/file-write/file-mutation-ownership'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import {
  captureRuntimeEnvironmentRequestRevision,
  getRuntimeEnvironmentRevision
} from '../../rpc/environment-revisions/runtime-environment-revision'
import {
  fencedRuntimeConnectionGeneration,
  getRuntimeEnvironmentConnectionGeneration
} from '@/store/slices/runtime-status/runtime-status-connection-generation'

type RuntimeFileMutationTarget = { kind: 'environment'; environmentId: string }
export type RuntimeFileImportSession = {
  target: RuntimeFileMutationTarget
  expectedEnvironmentPairingRevision: number | undefined
  expectedEnvironmentConnectionGeneration: number
  expectedEnvironmentRuntimeId: string
  assertCurrent: () => void
}

async function getRuntimeFileMutationStatus(
  target: RuntimeFileMutationTarget,
  expectedEnvironmentPairingRevision: number | undefined,
  wake?: true
): Promise<RuntimeStatus> {
  const status = await callRuntimeRpc<RuntimeStatus>(target, 'status.get', undefined, {
    timeoutMs: 15_000,
    expectedEnvironmentPairingRevision,
    ...(wake ? { wake } : {})
  })
  assertFileMutationOwnershipCapability(status)
  return status
}

export async function assertRuntimeFileMutationCapability(
  target: RuntimeFileMutationTarget,
  expectedEnvironmentPairingRevision: number | undefined,
  /** A person's act on this host, as a drop: the probe may wake a host stopped idle. */
  wake?: true
): Promise<string> {
  return (await getRuntimeFileMutationStatus(target, expectedEnvironmentPairingRevision, wake))
    .runtimeId
}

/** Thrown before sending, so nothing reached either runtime and a re-probed retry is safe. */
export class RuntimeConnectionChangedError extends Error {
  constructor() {
    super(RUNTIME_CONNECTION_CHANGED_MESSAGE)
  }
}

/**
 * The paired web client's transport refuses with the same wording before it sends; the desktop
 * transport answers `runtime_environment_changed` only before sending, when its socket reached
 * another runtime than the one probed.
 */
export function isRuntimeConnectionChangedError(error: unknown): boolean {
  return (
    error instanceof RuntimeConnectionChangedError ||
    (error instanceof RuntimeRpcCallError && error.code === 'runtime_environment_changed') ||
    (error instanceof Error && error.message === RUNTIME_CONNECTION_CHANGED_MESSAGE)
  )
}

export type RuntimeFileMutationPlan<TResult> =
  | { method?: RpcMethodName; params: unknown }
  | { result: TResult }

/**
 * `plan` sees the ownership probe's capabilities, so a capability-gated field costs no extra status
 * call. The send is pinned to that runtime and connection: a reconnect to an older one in between
 * would silently strip whatever the plan relied on.
 */
export async function callRuntimeFileMutationWithCapabilities<TResult>(
  target: RuntimeFileMutationTarget,
  method: RpcMethodName,
  plan: (capabilities: readonly string[]) => Promise<RuntimeFileMutationPlan<TResult>>,
  timeoutMs: number,
  expectedEnvironmentPairingRevision?: number,
  beforeSend?: () => void
): Promise<TResult> {
  const requestRevision = captureRuntimeEnvironmentRequestRevision(
    target.environmentId,
    expectedEnvironmentPairingRevision
  )
  const connectionGeneration = getRuntimeEnvironmentConnectionGeneration(target.environmentId)
  const status = await getRuntimeFileMutationStatus(target, requestRevision)
  const planned = await plan(status.capabilities ?? [])
  if ('result' in planned) {
    return planned.result
  }
  return callRuntimeRpc<TResult>(target, planned.method ?? method, planned.params, {
    timeoutMs,
    expectedEnvironmentPairingRevision: requestRevision,
    expectedEnvironmentRuntimeId: status.runtimeId,
    beforeSend: () => {
      if (
        getRuntimeEnvironmentConnectionGeneration(target.environmentId) !== connectionGeneration
      ) {
        throw new RuntimeConnectionChangedError()
      }
      beforeSend?.()
    }
  })
}

export async function callRuntimeFileMutation<TResult>(
  target: RuntimeFileMutationTarget,
  method: RpcMethodName,
  params: unknown,
  timeoutMs: number,
  expectedEnvironmentPairingRevision?: number,
  beforeSend?: () => void
): Promise<TResult> {
  const requestRevision = captureRuntimeEnvironmentRequestRevision(
    target.environmentId,
    expectedEnvironmentPairingRevision
  )
  await getRuntimeFileMutationStatus(target, requestRevision)
  return callRuntimeRpc<TResult>(target, method, params, {
    timeoutMs,
    expectedEnvironmentPairingRevision: requestRevision,
    beforeSend
  })
}

export function createRuntimeImportSessionGuard(
  environmentId: string,
  expectedEnvironmentPairingRevision: number | undefined,
  expectedEnvironmentConnectionGeneration: number,
  /** The caller's own fence; told the runtime the probe proved, so it may hold to it too. */
  assertCallerCurrent?: (provenRuntimeId?: string) => void,
  /** The runtime the import's probe proved and every send is pinned to. */
  expectedEnvironmentRuntimeId?: string
): () => void {
  let connectionGeneration = expectedEnvironmentConnectionGeneration
  return () => {
    if (getRuntimeEnvironmentRevision(environmentId) !== expectedEnvironmentPairingRevision) {
      throw new Error('Runtime pairing changed; retry the import.')
    }
    // Why: a replacement runtime keeps the pairing but invalidates its predecessor's capability proof.
    // A host the import's own probe woke from an idle stop answers as a new connection once the
    // window records it. That is the runtime the probe proved and every send is pinned to, on the
    // same pairing, so the import keeps going; any other connection still ends it.
    const held = fencedRuntimeConnectionGeneration(
      environmentId,
      connectionGeneration,
      expectedEnvironmentRuntimeId
    )
    if (held === null) {
      throw new Error('Runtime connection changed; retry the import.')
    }
    connectionGeneration = held
    assertCallerCurrent?.(expectedEnvironmentRuntimeId)
  }
}

// Async so a stale session rejects rather than throws: cleanup's `.catch(() => {})` must see it.
export async function callRuntimeFileImportMutation<TResult>(
  session: RuntimeFileImportSession,
  method: RpcMethodName,
  params: unknown,
  timeoutMs: number,
  options?: {
    /** Cleanup nobody asked for: it must never wake a host Orca stopped idle. */
    background?: boolean
    beforeSend?: () => void
  }
): Promise<TResult> {
  session.assertCurrent()
  return callRuntimeRpc<TResult>(session.target, method, params, {
    timeoutMs,
    beforeSend: options?.beforeSend,
    expectedEnvironmentPairingRevision: session.expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId: session.expectedEnvironmentRuntimeId,
    ...(options?.background ? { background: true } : {})
  })
}
