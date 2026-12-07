import type { BrowserSetGrabModeResult } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import type { BrowserGuestToolsTransport } from '../browser-guest-tools-transport'

/** How long Draw waits for the frame a host promised after its teardown before failing. */
export const REMOTE_CLEAN_FRAME_DEADLINE_MS = 5_000
/** Hosts that promise no frame get this long to stream the repaint; a still page sends none. */
export const REMOTE_UNMARKED_FRAME_GRACE_MS = 1_000

export type RemoteCleanCaptureRequest = {
  pageId: string
  requestId: string
  rpcSettled: boolean
  cancelled: boolean
  abortWait: (() => void) | null
}
export type PendingRemoteCleanCapture = { current: RemoteCleanCaptureRequest | null }
export type RemoteStreamedFrames = {
  url: string | null
  cleanMark: number | undefined
  epoch: number
  waiters: Set<() => void>
}

/**
 * Waits for a frame captured after the teardown: the one carrying the host's mark, or from a host
 * that sends no mark, the next frame, or the one already shown once the grace passes.
 */
function waitForCleanRemoteFrame(
  request: RemoteCleanCaptureRequest,
  pending: PendingRemoteCleanCapture,
  frames: RemoteStreamedFrames,
  cleanFrameMark: number | undefined
): Promise<boolean> {
  const epochAtClean = frames.epoch
  const check = (): boolean | null => {
    if (pending.current !== request || frames.url === null) {
      return false
    }
    const clean =
      cleanFrameMark === undefined
        ? frames.epoch > epochAtClean
        : (frames.cleanMark ?? 0) >= cleanFrameMark
    return clean ? true : null
  }
  const ready = check()
  if (ready !== null) {
    return Promise.resolve(ready)
  }
  return new Promise<boolean>((resolve) => {
    const settle = (ok: boolean): void => {
      clearTimeout(timer)
      frames.waiters.delete(onFrame)
      request.abortWait = null
      resolve(ok)
    }
    const onFrame = (): void => {
      const result = check()
      if (result !== null) {
        settle(result)
      }
    }
    request.abortWait = () => settle(false)
    frames.waiters.add(onFrame)
    const timer = setTimeout(
      () => settle(cleanFrameMark === undefined),
      cleanFrameMark === undefined ? REMOTE_UNMARKED_FRAME_GRACE_MS : REMOTE_CLEAN_FRAME_DEADLINE_MS
    )
  })
}

export async function settleRemoteCleanCapture(
  transport: Pick<BrowserGuestToolsTransport, 'setGrabMode' | 'cancelGrab'>,
  request: RemoteCleanCaptureRequest,
  pending: PendingRemoteCleanCapture,
  frames: RemoteStreamedFrames
): Promise<boolean> {
  let rpcTimer: ReturnType<typeof setTimeout> | undefined
  let rpcExpired = false
  try {
    const result = await new Promise<BrowserSetGrabModeResult | null>((resolve, reject) => {
      let done = false
      const finish = (outcome: BrowserSetGrabModeResult | null): void => {
        if (done) {
          return
        }
        done = true
        clearTimeout(rpcTimer)
        request.abortWait = null
        resolve(outcome)
      }
      request.abortWait = () => finish(null)
      rpcTimer = setTimeout(() => {
        rpcExpired = true
        finish(null)
      }, REMOTE_CLEAN_FRAME_DEADLINE_MS)
      transport
        .setGrabMode({
          browserPageId: request.pageId,
          enabled: false,
          requestId: request.requestId
        })
        .then(
          (res) => {
            request.rpcSettled = true
            finish(res)
          },
          (error) => {
            request.rpcSettled = true
            if (!done) {
              done = true
              clearTimeout(rpcTimer)
              request.abortWait = null
              reject(error)
            }
          }
        )
    })
    if (rpcExpired) {
      if (!request.rpcSettled && !request.cancelled) {
        void transport
          .cancelGrab({
            browserPageId: request.pageId,
            requestId: request.requestId
          })
          .catch(() => {})
      }
      return false
    }
    if (!result || pending.current !== request || !result.ok || result.clean !== true) {
      return false
    }
    const gotCleanFrame = await waitForCleanRemoteFrame(
      request,
      pending,
      frames,
      result.cleanFrameMark
    )
    return pending.current === request && gotCleanFrame
  } catch {
    return false
  } finally {
    clearTimeout(rpcTimer)
    if (pending.current === request) {
      pending.current = null
    }
  }
}
