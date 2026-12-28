import {
  encodeBrowserScreencastAck,
  encodeBrowserScreencastUpdateViewport,
  readBrowserScreencastFrameSeq
} from '../../../../../shared/browser/screencast/browser-screencast-protocol'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import { callRuntimeRpc, type RuntimeRpcCallOptions } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RemoteBrowserDialogPage } from './remote-browser-javascript-dialog'
import { remoteBrowserStreamUnsupportedError } from './remote-browser-stream-errors'
import type { RemoteBrowserViewportSize } from './remote-browser-stream-tokens'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const ACK_COALESCE_FRAMES = 2
const ACK_COALESCE_MS = 32

export async function assertRemoteBrowserScreencastSupported(args: {
  environmentId: string
  supportsScreencast?: (environmentId: string) => boolean | undefined
  callRpc: (
    target: RuntimeClientTarget,
    method: 'status.get',
    params?: RpcSendParams<'status.get'>,
    options?: RuntimeRpcCallOptions
  ) => Promise<RpcResultByMethod['status.get']>
}): Promise<void> {
  const cached = args.supportsScreencast?.(args.environmentId)
  if (cached === true) {
    return
  }
  if (cached === false) {
    throw remoteBrowserStreamUnsupportedError()
  }
  const status = await args.callRpc(
    { kind: 'environment', environmentId: args.environmentId },
    'status.get',
    undefined,
    { timeoutMs: 15_000 }
  )
  if (!status.capabilities?.includes('browser.screencast.v1')) {
    throw remoteBrowserStreamUnsupportedError()
  }
}

export type RemoteBrowserScreencastControlChannel = {
  onReady: (ackSubscriptionId: string | null, binaryControl: boolean) => void
  attachBinarySender: (
    sendBinary?: (bytes: Uint8Array<ArrayBufferLike>) => void,
    trySendBinary?: (bytes: Uint8Array<ArrayBufferLike>) => Promise<boolean>
  ) => void
  noteFrame: (bytes: Uint8Array<ArrayBufferLike>) => void
  updateViewport: (
    viewportSize: RemoteBrowserViewportSize,
    deviceScaleFactor: number,
    requestId?: number
  ) => Promise<boolean> | null
  dispose: () => void
}

/** Manages coalesced frame ACKs (binary on new hosts, RPC fallback on old) and in-place binary viewport updates. */
export function createRemoteBrowserScreencastControlChannel(args: {
  target: RemoteBrowserDialogPage['target']
  isCurrent: () => boolean
}): RemoteBrowserScreencastControlChannel {
  let ackSubscriptionId: string | null = null
  let hostEchoedBinaryControl = false
  let sendBinaryControl: ((bytes: Uint8Array<ArrayBufferLike>) => void) | undefined
  let trySendBinaryControl: ((bytes: Uint8Array<ArrayBufferLike>) => Promise<boolean>) | undefined
  let sentFirstAck = false
  let pendingAckSeq: number | null = null
  let unackedFrames = 0
  let ackFlushTimer: ReturnType<typeof setTimeout> | null = null

  const canSendBinaryAck = (): boolean =>
    hostEchoedBinaryControl && typeof sendBinaryControl === 'function'

  const canSendBinaryViewportUpdate = (): boolean =>
    hostEchoedBinaryControl &&
    (typeof trySendBinaryControl === 'function' || typeof sendBinaryControl === 'function')

  const clearAckTimer = (): void => {
    if (ackFlushTimer !== null) {
      clearTimeout(ackFlushTimer)
      ackFlushTimer = null
    }
  }

  const flushAck = (): void => {
    clearAckTimer()
    const seq = pendingAckSeq
    pendingAckSeq = null
    unackedFrames = 0
    if (seq === null || !args.isCurrent()) {
      return
    }
    if (canSendBinaryAck()) {
      sendBinaryControl!(encodeBrowserScreencastAck(seq))
      return
    }
    if (ackSubscriptionId) {
      void callRuntimeRpc(
        args.target,
        'browser.screencast.ack',
        { subscriptionId: ackSubscriptionId, seq },
        { skipCompatibilityCheck: true, suppressFeatureInteraction: true, background: true }
      ).catch(() => {})
    }
  }

  return {
    onReady(nextAckSubscriptionId, binaryControl) {
      ackSubscriptionId = nextAckSubscriptionId
      hostEchoedBinaryControl = binaryControl
    },
    attachBinarySender(sendBinary, trySendBinary) {
      sendBinaryControl = sendBinary
      trySendBinaryControl = trySendBinary
    },
    noteFrame(bytes) {
      const seq = readBrowserScreencastFrameSeq(bytes)
      if ((!canSendBinaryAck() && !ackSubscriptionId) || seq === null || !args.isCurrent()) {
        return
      }
      pendingAckSeq = seq
      unackedFrames += 1
      if (!sentFirstAck || unackedFrames >= ACK_COALESCE_FRAMES) {
        sentFirstAck = true
        flushAck()
      } else if (ackFlushTimer === null) {
        ackFlushTimer = setTimeout(flushAck, ACK_COALESCE_MS)
      }
    },
    updateViewport(viewportSize, deviceScaleFactor, requestId) {
      if (!canSendBinaryViewportUpdate()) {
        return null
      }
      const payload = encodeBrowserScreencastUpdateViewport({
        viewportWidth: viewportSize.width,
        viewportHeight: viewportSize.height,
        deviceScaleFactor: viewportSize.device?.deviceScaleFactor ?? deviceScaleFactor,
        mobile: viewportSize.device?.mobile === true,
        maxWidth: 3840,
        maxHeight: 2160,
        ...(requestId !== undefined ? { requestId } : {})
      })
      if (trySendBinaryControl) {
        return trySendBinaryControl(payload).catch(() => false)
      }
      sendBinaryControl!(payload)
      return Promise.resolve(true)
    },
    dispose: clearAckTimer
  }
}
