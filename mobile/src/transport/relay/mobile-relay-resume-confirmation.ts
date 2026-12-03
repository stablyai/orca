import {
  PairingGetEndpointsResultSchema,
  type DeviceResumeConfirmed
} from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { settleMobileRuntimeCapabilities } from '../connection/mobile-runtime-capability-negotiation'
import type { RpcResponse } from '../rpc/rpc-wire-types'

// Pipelines capability advertisement (counter 1) ahead of pairing.getEndpoints (counter 2) so post-auth RPCs observe capabilities in FIFO order.
export async function confirmMobileRelayResume(args: {
  relayHostId: string
  resumeConfirmReqId: string
  hostId?: string
  isClosed: () => boolean
  sendEarlyRpc: (method: string, params: unknown) => Promise<RpcResponse>
}): Promise<DeviceResumeConfirmed | null> {
  const capsPromise = settleMobileRuntimeCapabilities(
    (method, params) =>
      args.sendEarlyRpc(method, params).catch((error) => {
        if (args.isClosed()) {
          return { id: '', ok: true, result: { ok: true } }
        }
        throw error
      }),
    args.hostId
  )
  capsPromise.catch(() => {})
  const response = await args.sendEarlyRpc('pairing.getEndpoints', {
    resumeConfirmReqId: args.resumeConfirmReqId
  })
  if (args.isClosed()) {
    return null
  }
  if (!response.ok) {
    throw new Error(response.error.code)
  }
  const result = PairingGetEndpointsResultSchema.parse(response.result)
  if (!result.resumeConfirmation || result.relay?.relayHostId !== args.relayHostId) {
    throw new Error('relay resume confirmation missing')
  }
  await capsPromise
  return result.resumeConfirmation
}

export type ResumeConfirmationWaitOutcome<T> =
  | { status: 'confirmed'; value: T }
  | { status: 'failed' }
  | { status: 'released-early' }

export function waitForResumeConfirmationWithAbort<T>(
  promise: Promise<T | null>,
  aborted: () => boolean,
  subscribeAbort: (check: () => void) => () => void,
  shouldReleaseEarly?: () => boolean
): Promise<ResumeConfirmationWaitOutcome<T>> {
  if (aborted()) {
    return Promise.reject(new Error('migration superseded'))
  }
  if (shouldReleaseEarly?.()) {
    return Promise.resolve({ status: 'released-early' })
  }
  return new Promise<ResumeConfirmationWaitOutcome<T>>((resolve, reject) => {
    let settled = false
    const unsubscribe = subscribeAbort(() => {
      if (settled) {
        return
      }
      if (aborted()) {
        settled = true
        unsubscribe()
        reject(new Error('migration superseded'))
      } else if (shouldReleaseEarly?.()) {
        settled = true
        unsubscribe()
        resolve({ status: 'released-early' })
      }
    })
    void promise.then(
      (value) => {
        if (!settled) {
          settled = true
          unsubscribe()
          resolve(value ? { status: 'confirmed', value } : { status: 'failed' })
        }
      },
      (error: unknown) => {
        if (!settled) {
          settled = true
          unsubscribe()
          reject(error)
        }
      }
    )
  })
}
