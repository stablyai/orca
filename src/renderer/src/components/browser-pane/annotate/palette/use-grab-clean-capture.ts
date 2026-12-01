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

/** Bounds how long remote Draw waits for a post-teardown streamed frame before failing cleanly. */
export const REMOTE_CLEAN_FRAME_DEADLINE_MS = 5_000

type RemoteCleanCaptureRequest = CleanCaptureRequest & {
  rpcSettled: boolean
  cancelled: boolean
  abortWait: (() => void) | null
}
type PendingRemoteCleanCapture = { current: RemoteCleanCaptureRequest | null }
type RemoteFrameWaiter = (hasFrame: boolean) => void

function waitForPostCleanRemoteFrame(
  request: RemoteCleanCaptureRequest,
  pending: PendingRemoteCleanCapture,
  epochAfterClean: number,
  latestFrameUrlRef: RefObject<string | null>,
  frameEpochRef: RefObject<number>,
  frameWaitersRef: RefObject<Set<RemoteFrameWaiter>>
): Promise<boolean> {
  if (pending.current !== request || latestFrameUrlRef.current === null) {
    return Promise.resolve(false)
  }
  if (frameEpochRef.current > epochAfterClean) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (ok: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      frameWaitersRef.current.delete(onFrame)
      if (request.abortWait === abort) {
        request.abortWait = null
      }
      resolve(ok)
    }
    const abort = (): void => settle(false)
    const onFrame: RemoteFrameWaiter = (hasFrame) => {
      if (!hasFrame || pending.current !== request) {
        settle(false)
        return
      }
      if (frameEpochRef.current > epochAfterClean) {
        settle(true)
      }
    }
    request.abortWait = abort
    frameWaitersRef.current.add(onFrame)
    timer = setTimeout(abort, REMOTE_CLEAN_FRAME_DEADLINE_MS)
  })
}

async function settleRemoteCleanCapture(
  transport: Pick<BrowserGuestToolsTransport, 'setGrabMode'>,
  request: RemoteCleanCaptureRequest,
  pending: PendingRemoteCleanCapture,
  latestFrameUrlRef: RefObject<string | null>,
  frameEpochRef: RefObject<number>,
  frameWaitersRef: RefObject<Set<RemoteFrameWaiter>>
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
    const epochAfterClean = frameEpochRef.current
    const gotCleanFrame = await waitForPostCleanRemoteFrame(
      request,
      pending,
      epochAfterClean,
      latestFrameUrlRef,
      frameEpochRef,
      frameWaitersRef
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
 * requires `clean: true` plus a post-teardown streamed frame before snapshotting `<img>`, and skips
 * the round trip when no picker was active (idle or failed arm).
 */
export function useRemoteStreamedDrawCapture(
  transport: Pick<BrowserGuestToolsTransport, 'setGrabMode' | 'cancelGrab'>,
  grabActiveRef: RefObject<boolean>,
  frameUrl: string | null,
  resetKey?: string
): DrawCleanCapture {
  const pending = useRef<RemoteCleanCaptureRequest | null>(null)
  // Retains failed teardown state after cancelPendingBrowserCapture resets grab.state to idle.
  const unconfirmedTeardownRef = useRef(false)
  const latestFrameUrlRef = useRef<string | null>(frameUrl)
  const frameEpochRef = useRef(0)
  const frameWaitersRef = useRef(new Set<RemoteFrameWaiter>())

  useEffect(() => {
    if (frameUrl === null) {
      latestFrameUrlRef.current = null
      for (const notify of frameWaitersRef.current) {
        notify(false)
      }
      return
    }
    if (frameUrl !== latestFrameUrlRef.current) {
      latestFrameUrlRef.current = frameUrl
      frameEpochRef.current += 1
      for (const notify of frameWaitersRef.current) {
        notify(true)
      }
    }
  }, [frameUrl])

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
        latestFrameUrlRef,
        frameEpochRef,
        frameWaitersRef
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
