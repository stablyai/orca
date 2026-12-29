import {
  PairingGetEndpointsResultSchema,
  type DeviceResumeConfirmed
} from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { settleMobileRuntimeCapabilities } from '../connection/mobile-runtime-capability-negotiation'
import type { RpcResponse } from '../rpc/rpc-wire-types'
import type { ShowPass } from '../../account/computers/phone-pass'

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

export function createMobileRelayResumeConfirmationTracker(args: {
  relayHostId: string
  resumeConfirmReqId: string
  hostId?: string
  showPass?: ShowPass
  isClosed: () => boolean
  sendEarlyRpc: (method: string, params: unknown) => Promise<RpcResponse>
  onConfirmed: (confirmed: DeviceResumeConfirmed) => void
  onError: (error: Error) => void
}) {
  let started = false
  let completion: Promise<void> | null = null
  let confirmation: DeviceResumeConfirmed | null = null
  let resolvePromise: ((value: DeviceResumeConfirmed | null) => void) | null = null
  const promise = new Promise<DeviceResumeConfirmed | null>((resolve) => {
    resolvePromise = resolve
  })
  const settle = (value: DeviceResumeConfirmed | null): void => {
    resolvePromise?.(value)
    resolvePromise = null
  }
  const start = (): Promise<void> => {
    if (completion) {
      return completion
    }
    if (started || args.isClosed()) {
      return Promise.resolve()
    }
    started = true
    completion = (async () => {
      try {
        if (args.showPass) {
          await args.showPass(args.sendEarlyRpc)
        }
        const confirmed = await confirmMobileRelayResume(args)
        if (!confirmed || args.isClosed()) {
          return
        }
        confirmation = confirmed
        args.onConfirmed(confirmed)
        settle(confirmed)
      } catch (error) {
        args.onError(error instanceof Error ? error : new Error(String(error)))
      }
    })()
    return completion
  }
  return {
    // Overlap showPass + capabilities + pairing.getEndpoints with e2ee_auth in strict FIFO order.
    startEarly: (): void => {
      void start()
    },
    startAuthenticated: (connected: () => void): void => {
      if (args.showPass) {
        // The confirmation needs the pass, so its answer is what tells that the computer serves this phone.
        void start().then(() => args.isClosed() || connected())
        return
      }
      void start()
      connected()
    },
    getConfirmation: () => confirmation,
    whenConfirmed: () => promise,
    cancel: () => settle(null)
  }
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
