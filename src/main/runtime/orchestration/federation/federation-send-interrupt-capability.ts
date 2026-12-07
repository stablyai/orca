import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { INTERRUPT_UNAVAILABLE } from '../../../../shared/rpc-contract/orchestration/orchestration-params'
import { OrchestrationError } from '../orchestration-error'

function isInterruptSend(method: string, params: unknown): params is { interrupt: true } {
  return (
    method === 'orchestration.send' &&
    typeof params === 'object' &&
    params !== null &&
    'interrupt' in params &&
    params.interrupt === true
  )
}

function isReadOnlyWorkerStart(method: string, params: unknown): boolean {
  return (
    (method === 'orchestration.workerStart' || method === 'orchestration.federationAttachStart') &&
    typeof params === 'object' &&
    params !== null &&
    'readonly' in params &&
    params.readonly === true
  )
}

/** Pins a mutation to the incarnation that proved the contract, re-verifying on restart or downgrade.
 *  Never caches a missing `--interrupt` or `--readonly` capability across a paired-server restart. */
export async function sendOnVerifiedFederationRuntime(args: {
  selector: string
  method: string
  params: unknown
  verifiedRuntimeIds: Map<string, string>
  verifiedInterruptSupport: Map<string, boolean>
  verifiedReadOnlySupport?: Map<string, boolean>
  send: (expectedRuntimeId: string, params: unknown) => Promise<RuntimeRpcResponse<unknown>>
  verify: () => Promise<{
    runtimeId: string
    supportsSendInterrupt: boolean
    supportsWorkerReadOnly?: boolean
  }>
}): Promise<RuntimeRpcResponse<unknown>> {
  const {
    selector,
    method,
    params,
    verifiedRuntimeIds,
    verifiedInterruptSupport,
    verifiedReadOnlySupport,
    send,
    verify
  } = args
  const verifiedRuntimeId = verifiedRuntimeIds.get(selector)
  const needsInterrupt = isInterruptSend(method, params)
  const needsReadOnly = isReadOnlyWorkerStart(method, params)
  const forgetVerified = () => {
    verifiedRuntimeIds.delete(selector)
    verifiedInterruptSupport.delete(selector)
    verifiedReadOnlySupport?.delete(selector)
  }
  const sendVerified = async (
    runtimeId: string,
    supportsInterrupt: boolean,
    supportsReadOnly: boolean
  ) => {
    if (needsReadOnly && !supportsReadOnly) {
      throw new OrchestrationError(
        'incompatible_runtime',
        'Connected worker server does not support --readonly workers. Update Orca on the worker server and try again.',
        { effectsApplied: false }
      )
    }
    if (!needsInterrupt || supportsInterrupt) {
      return send(runtimeId, params)
    }
    const { interrupt: _interrupt, ...plainSend } = params
    const response = await send(runtimeId, plainSend)
    if (response.ok && typeof response.result === 'object' && response.result !== null) {
      return { ...response, result: { ...response.result, interrupt: INTERRUPT_UNAVAILABLE } }
    }
    return response
  }
  const cachedSupportsInterrupt = verifiedInterruptSupport.get(selector) === true
  const cachedSupportsReadOnly = verifiedReadOnlySupport?.get(selector) === true

  if (
    verifiedRuntimeId &&
    (!needsInterrupt || cachedSupportsInterrupt) &&
    (!needsReadOnly || cachedSupportsReadOnly)
  ) {
    const response = await send(verifiedRuntimeId, params)
    if (response.ok || response.error.code !== 'runtime_environment_changed') {
      return response
    }
    forgetVerified()
  }

  const verified = await verify()
  const response = await sendVerified(
    verified.runtimeId,
    verified.supportsSendInterrupt,
    verified.supportsWorkerReadOnly === true
  )
  if (!response.ok && response.error.code === 'runtime_environment_changed') {
    forgetVerified()
    const rechecked = await verify()
    return sendVerified(
      rechecked.runtimeId,
      rechecked.supportsSendInterrupt,
      rechecked.supportsWorkerReadOnly === true
    )
  }
  return response
}

export type FederationVerifiedCapabilities = {
  runtimeIds: Map<string, string>
  interruptSupport: Map<string, boolean>
  readOnlySupport: Map<string, boolean>
  record: (
    selector: string,
    verified: { runtimeId: string; supportsSendInterrupt: boolean; supportsWorkerReadOnly: boolean }
  ) => void
  clear: (selector?: string) => void
}

export function createFederationVerifiedCapabilities(): FederationVerifiedCapabilities {
  const runtimeIds = new Map<string, string>()
  const interruptSupport = new Map<string, boolean>()
  const readOnlySupport = new Map<string, boolean>()
  return {
    runtimeIds,
    interruptSupport,
    readOnlySupport,
    record: (selector, verified) => {
      runtimeIds.set(selector, verified.runtimeId)
      interruptSupport.set(selector, verified.supportsSendInterrupt)
      readOnlySupport.set(selector, verified.supportsWorkerReadOnly)
    },
    clear: (selector) => {
      for (const map of [runtimeIds, interruptSupport, readOnlySupport]) {
        if (selector === undefined) {
          map.clear()
        } else {
          map.delete(selector)
        }
      }
    }
  }
}

export function sendResult(response: RuntimeRpcResponse<unknown>): unknown {
  if (response.ok === false) {
    throw new OrchestrationError(response.error.code, response.error.message, response.error.data)
  }
  return response.result
}
