import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcMethodName } from '#shared/rpc-contract/rpc-params-catalog.generated'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '../../../web/runtime/client/web-runtime-request-registry'
import {
  FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY,
  FILE_MUTATION_OWNERSHIP_UPDATE_REQUIRED_MESSAGE
} from '#shared/file-access/files-runtime-capabilities'
import { assertFileMutationOwnershipCapability } from '#shared/file-write/file-mutation-ownership'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { hasRecentUserGestureFor } from '../../rpc/calls/runtime-rpc-background-read'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '../../rpc/calls/runtime-rpc-result'
import {
  clearRuntimeCompatibilityCache,
  getCachedRuntimeCompatibilityCheck
} from '../../rpc/compatibility/runtime-compatibility-cache'
import { ensureRuntimeEnvironmentCompatible } from '../../rpc/compatibility/runtime-compatibility-probe'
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
  /** Throws once nothing is left to upload, so setup sends no further write. */
  throwIfCancelled?: () => void
}

async function getRuntimeFileMutationStatus(
  target: RuntimeFileMutationTarget,
  expectedEnvironmentPairingRevision: number | undefined,
  wake?: boolean,
  personAsked?: boolean
): Promise<RuntimeStatus> {
  const status = await callRuntimeRpc<Extract<RpcResultByMethod['status.get'], RuntimeStatus>>(
    target,
    'status.get',
    undefined,
    {
      timeoutMs: 15_000,
      expectedEnvironmentPairingRevision,
      ...(wake !== undefined ? { wake } : {}),
      ...(personAsked !== undefined ? { personAsked } : {})
    }
  )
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

type RuntimeFileMutationPlan<TResult> =
  | { method?: RpcMethodName; params: unknown; expectedEnvironmentRuntimeId?: string }
  | { result: TResult }
  | { missingCapability: Error }

/**
 * `plan` sees the ownership probe's capabilities, so a capability-gated field costs no extra status
 * call. The send is pinned to that runtime and connection: a reconnect to an older one in between
 * would silently strip whatever the plan relied on.
 */
export async function callRuntimeFileMutationWithCapabilities<TResult>(
  target: RuntimeFileMutationTarget,
  method: RpcMethodName,
  plan: (caps: readonly string[], runtimeId: string) => Promise<RuntimeFileMutationPlan<TResult>>,
  timeoutMs: number,
  expectedEnvironmentPairingRevision?: number,
  beforeSend?: (provenRuntimeId?: string) => void,
  expectedEnvironmentRuntimeId?: string
): Promise<TResult> {
  const requestRevision = captureRuntimeEnvironmentRequestRevision(
    target.environmentId,
    expectedEnvironmentPairingRevision
  )
  // Captured before any await: a gesture that woke a relayed host may expire before the write runs.
  const wake = hasRecentUserGestureFor(target.environmentId)
  let retriedChanged = false
  let retriedCapability = false
  for (;;) {
    const cached = getCachedRuntimeCompatibilityCheck(target.environmentId, {})
    const kept = Boolean(cached?.provenCompatible && cached.status !== null)
    try {
      const status =
        (await ensureRuntimeEnvironmentCompatible(target.environmentId, {
          timeoutMs: 15_000,
          expectedEnvironmentPairingRevision: requestRevision,
          wake
        })) ?? (await getRuntimeFileMutationStatus(target, requestRevision, wake, false))
      if (
        expectedEnvironmentRuntimeId !== undefined &&
        status.runtimeId !== expectedEnvironmentRuntimeId
      ) {
        throw new RuntimeConnectionChangedError()
      }
      const connectionGeneration = getRuntimeEnvironmentConnectionGeneration(target.environmentId)
      const planned: RuntimeFileMutationPlan<TResult> = !status.capabilities?.includes(
        FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY
      )
        ? { missingCapability: new Error(FILE_MUTATION_OWNERSHIP_UPDATE_REQUIRED_MESSAGE) }
        : await plan(status.capabilities ?? [], status.runtimeId)
      if ('missingCapability' in planned) {
        if (!retriedCapability && kept) {
          retriedCapability = true
          clearRuntimeCompatibilityCache(target.environmentId)
          if (getRuntimeEnvironmentRevision(target.environmentId) === requestRevision) {
            continue
          }
        }
        throw planned.missingCapability
      }
      if ('result' in planned) {
        return planned.result
      }
      const pinnedRuntimeId = expectedEnvironmentRuntimeId ?? planned.expectedEnvironmentRuntimeId
      if (pinnedRuntimeId !== undefined && status.runtimeId !== pinnedRuntimeId) {
        throw new RuntimeConnectionChangedError()
      }
      const provenRuntimeId = pinnedRuntimeId ?? status.runtimeId
      return await callRuntimeRpc<TResult>(target, planned.method ?? method, planned.params, {
        timeoutMs,
        expectedEnvironmentPairingRevision: requestRevision,
        expectedEnvironmentRuntimeId: provenRuntimeId,
        wake,
        personAsked: false,
        beforeSend: () => {
          if (
            fencedRuntimeConnectionGeneration(
              target.environmentId,
              connectionGeneration,
              provenRuntimeId
            ) === null
          ) {
            throw new RuntimeConnectionChangedError()
          }
          beforeSend?.(provenRuntimeId)
        }
      })
    } catch (error) {
      const changed = isRuntimeConnectionChangedError(error)
      if (changed || error instanceof RuntimeConnectionChangedBeforeSendError) {
        clearRuntimeCompatibilityCache(target.environmentId)
      }
      if (
        !changed ||
        retriedChanged ||
        getRuntimeEnvironmentRevision(target.environmentId) !== requestRevision
      ) {
        throw error
      }
      retriedChanged = true
    }
  }
}

export async function callRuntimeFileMutation<TResult>(
  target: RuntimeFileMutationTarget,
  method: RpcMethodName,
  params: unknown,
  timeout: number | { timeoutMs: number; responseTimeoutMs: number },
  expectedEnvironmentPairingRevision?: number,
  beforeSend?: (provenRuntimeId?: string) => void,
  expectedEnvironmentRuntimeId?: string
): Promise<TResult> {
  const requestRevision = captureRuntimeEnvironmentRequestRevision(
    target.environmentId,
    expectedEnvironmentPairingRevision
  )
  const wake = hasRecentUserGestureFor(target.environmentId)
  const status = await getRuntimeFileMutationStatus(target, requestRevision, wake, false)
  if (
    expectedEnvironmentRuntimeId !== undefined &&
    status.runtimeId !== expectedEnvironmentRuntimeId
  ) {
    throw new RuntimeConnectionChangedError()
  }
  const runtimeId = expectedEnvironmentRuntimeId ?? status.runtimeId
  return callRuntimeRpc<TResult>(target, method, params, {
    ...(typeof timeout === 'number' ? { timeoutMs: timeout } : timeout),
    expectedEnvironmentPairingRevision: requestRevision,
    expectedEnvironmentRuntimeId: runtimeId,
    refreshStaleCompatibilityOnPinMismatch: true,
    wake,
    personAsked: false,
    beforeSend: () => beforeSend?.(runtimeId)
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
