import { useCallback, useRef, type RefObject } from 'react'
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

async function settleRemoteCleanCapture(
  transport: Pick<BrowserGuestToolsTransport, 'setGrabMode'>,
  request: CleanCaptureRequest,
  pending: PendingCleanCapture
): Promise<boolean> {
  try {
    const result = await transport.setGrabMode({
      browserPageId: request.pageId,
      enabled: false,
      requestId: request.requestId
    })
    return pending.current === request && result.ok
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
 * skips the round trip when no picker is active (idle or error), and lets markup snapshot the frame.
 */
export function useRemoteStreamedDrawCapture(
  transport: Pick<BrowserGuestToolsTransport, 'setGrabMode' | 'cancelGrab'>,
  grabActiveRef: RefObject<boolean>
): DrawCleanCapture {
  const pending = useRef<CleanCaptureRequest | null>(null)
  const cancelClean = useCallback(() => {
    const request = pending.current
    pending.current = null
    if (request) {
      void transport
        .cancelGrab({
          browserPageId: request.pageId,
          requestId: request.requestId
        })
        .catch(() => {})
    }
  }, [transport])
  const waitForCleanPage = useCallback(
    async (pageId: string): Promise<boolean> => {
      cancelClean()
      if (!grabActiveRef.current) {
        return true
      }
      const request: CleanCaptureRequest = {
        pageId,
        requestId: `draw-clean-${createNonSecureContextUuid()}`
      }
      pending.current = request
      return settleRemoteCleanCapture(transport, request, pending)
    },
    [cancelClean, grabActiveRef, transport]
  )
  return { waitForCleanPage, cancelClean }
}
