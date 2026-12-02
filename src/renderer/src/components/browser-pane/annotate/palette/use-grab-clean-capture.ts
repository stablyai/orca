import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { BrowserGuestToolsTransport } from '../browser-guest-tools-transport'
import { flattenCapturedPage, type MarkupBaseImage } from '../capture/markup-base-image'

type CleanCaptureRequest = { pageId: string; requestId: string }
type PendingCleanCapture = { current: CleanCaptureRequest | null }

export type DrawCleanCapture = {
  waitForCleanPage: (pageId: string) => Promise<boolean>
  /** When set, replaces markup's default capture source (local guests capture through main). */
  captureCleanPage?: (pageId: string) => Promise<MarkupBaseImage>
  cancelClean: () => void
}

async function settleCleanCapture(
  request: CleanCaptureRequest,
  pending: PendingCleanCapture
): Promise<boolean> {
  try {
    const result = await window.api.browser.setGrabMode({
      browserPageId: request.pageId,
      enabled: false,
      requestId: request.requestId
    })
    return pending.current === request && result.ok && result.clean === true
  } catch {
    return false
  } finally {
    if (pending.current === request) {
      pending.current = null
    }
  }
}

/**
 * Draw's whole wait for main, from before its clean is admitted (which waits for the page's load)
 * through the readback: the bound Draw had when it captured in the renderer.
 */
export const DRAW_CAPTURE_DEADLINE_MS = 10_000

async function captureCleanRequest(
  request: CleanCaptureRequest,
  pending: PendingCleanCapture
): Promise<MarkupBaseImage> {
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      expired = true
      resolve(null)
    }, DRAW_CAPTURE_DEADLINE_MS)
  })
  try {
    const capture = await Promise.race([
      window.api.browser.captureCleanPage({
        browserPageId: request.pageId,
        requestId: request.requestId
      }),
      deadline
    ])
    if (expired) {
      // Retire this exact request in main, so it never captures or opens after Draw gave up; the
      // page's own load is left alone.
      if (pending.current === request) {
        pending.current = null
        void window.api.browser
          .cancelGrab({ browserPageId: request.pageId, requestId: request.requestId })
          .catch(() => {})
      }
      throw new Error('markup: the clean page capture timed out')
    }
    if (!capture || pending.current !== request) {
      throw new Error('markup: the clean page capture was superseded')
    }
    return await flattenCapturedPage(capture)
  } finally {
    clearTimeout(timer)
    if (pending.current === request) {
      pending.current = null
    }
  }
}

/** Cancellation targets this exact request, including while it waits for the guest to load. */
export function useGrabCleanCapture(): {
  waitForCleanPage: (pageId: string) => Promise<boolean>
  /** Removes the picker again and captures that same document in one step main serializes with arming. */
  captureCleanPage: (pageId: string) => Promise<MarkupBaseImage>
  cancelClean: () => void
} {
  const pending = useRef<CleanCaptureRequest | null>(null)
  const cancelClean = useCallback(() => {
    const request = pending.current
    pending.current = null
    if (request) {
      void window.api.browser
        .cancelGrab({
          browserPageId: request.pageId,
          requestId: request.requestId
        })
        .catch(() => {})
    }
  }, [])
  const begin = useCallback(
    (pageId: string): CleanCaptureRequest => {
      cancelClean()
      const request = { pageId, requestId: `draw-clean-${createNonSecureContextUuid()}` }
      pending.current = request
      return request
    },
    [cancelClean]
  )
  const waitForCleanPage = useCallback(
    (pageId: string): Promise<boolean> => settleCleanCapture(begin(pageId), pending),
    [begin]
  )
  const captureCleanPage = useCallback(
    (pageId: string): Promise<MarkupBaseImage> => captureCleanRequest(begin(pageId), pending),
    [begin]
  )
  return { waitForCleanPage, captureCleanPage, cancelClean }
}

/** How long Draw waits for the frame a host promised after its teardown before failing. */
export const REMOTE_CLEAN_FRAME_DEADLINE_MS = 5_000
/** Hosts that promise no frame get this long to stream the repaint; a still page sends none. */
export const REMOTE_UNMARKED_FRAME_GRACE_MS = 1_000

type RemoteCleanCaptureRequest = CleanCaptureRequest & {
  rpcSettled: boolean
  cancelled: boolean
  abortWait: (() => void) | null
}
type PendingRemoteCleanCapture = { current: RemoteCleanCaptureRequest | null }
type RemoteStreamedFrames = {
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

async function settleRemoteCleanCapture(
  transport: Pick<BrowserGuestToolsTransport, 'setGrabMode'>,
  request: RemoteCleanCaptureRequest,
  pending: PendingRemoteCleanCapture,
  frames: RemoteStreamedFrames
): Promise<boolean> {
  try {
    const result = await transport.setGrabMode({
      browserPageId: request.pageId,
      enabled: false,
      requestId: request.requestId
    })
    request.rpcSettled = true
    if (pending.current !== request || !result.ok || result.clean !== true) {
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
    if (pending.current === request) {
      pending.current = null
    }
  }
}

/**
 * Draw's clean-teardown adapter for a streamed page: tears down an active remote picker over RPC,
 * requires `clean: true` plus a frame captured after the teardown before markup snapshots `<img>`,
 * and skips the round trip when no picker was active (idle or failed arm).
 */
export function useRemoteStreamedDrawCapture(
  transport: Pick<BrowserGuestToolsTransport, 'setGrabMode' | 'cancelGrab'>,
  grabActiveRef: RefObject<boolean>,
  frame: { url: string | null; cleanMark: number | undefined },
  resetKey: string,
  subscribeFrames?: (
    listener: (next: { url: string | null; cleanMark: number | undefined }) => void
  ) => () => void
): DrawCleanCapture {
  const pending = useRef<RemoteCleanCaptureRequest | null>(null)
  // A failed teardown resets grab.state to idle while the host's picker may still be up.
  const unconfirmedTeardownRef = useRef(false)
  const framesRef = useRef<RemoteStreamedFrames>({
    url: frame.url,
    cleanMark: frame.cleanMark,
    epoch: 0,
    waiters: new Set()
  })

  const applyFrameUpdate = useCallback(
    (next: { url: string | null; cleanMark: number | undefined }): void => {
      const frames = framesRef.current
      if (next.url !== frames.url) {
        frames.epoch += 1
      }
      frames.url = next.url
      frames.cleanMark = next.cleanMark
      for (const notify of Array.from(frames.waiters)) {
        notify()
      }
    },
    []
  )

  const { url: frameUrl, cleanMark: frameCleanMark } = frame
  useEffect(() => {
    if (subscribeFrames) {
      return subscribeFrames(applyFrameUpdate)
    }
    applyFrameUpdate({ url: frameUrl, cleanMark: frameCleanMark })
    return undefined
  }, [applyFrameUpdate, frameCleanMark, frameUrl, subscribeFrames])

  useEffect(() => {
    unconfirmedTeardownRef.current = false
  }, [resetKey])

  const cancelClean = useCallback(() => {
    const request = pending.current
    pending.current = null
    if (request) {
      request.cancelled = true
      request.abortWait?.()
      if (!request.rpcSettled) {
        void transport
          .cancelGrab({
            browserPageId: request.pageId,
            requestId: request.requestId
          })
          .catch(() => {})
      }
    }
  }, [transport])

  useEffect(() => () => cancelClean(), [cancelClean])

  const waitForCleanPage = useCallback(
    async (pageId: string): Promise<boolean> => {
      cancelClean()
      if (!grabActiveRef.current && !unconfirmedTeardownRef.current) {
        return true
      }
      const request: RemoteCleanCaptureRequest = {
        pageId,
        requestId: `draw-clean-${createNonSecureContextUuid()}`,
        rpcSettled: false,
        cancelled: false,
        abortWait: null
      }
      pending.current = request
      const confirmed = await settleRemoteCleanCapture(
        transport,
        request,
        pending,
        framesRef.current
      )
      if (confirmed) {
        unconfirmedTeardownRef.current = false
      } else if (!request.cancelled) {
        unconfirmedTeardownRef.current = true
      }
      return confirmed
    },
    [cancelClean, grabActiveRef, transport]
  )
  return { waitForCleanPage, cancelClean }
}
