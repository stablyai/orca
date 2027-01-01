import type { MutableRefObject } from 'react'
import type {
  BrowserGrabPayload,
  BrowserGrabScreenshot,
  GrabIntent
} from '#shared/browser/element-grab/browser-grab-types'
import { copyGrabPayloadText } from './grab-text-copy'
import type { GrabModeHook } from './useGrabMode'
import type { ShowGrabToast } from '../../describe-page/browser-page-types'
import { translate } from '@/i18n/i18n'
import {
  hoverReadFailedGrabToastMessage,
  noHoverGrabToastMessage,
  noScreenshotGrabToastMessage
} from './grab-toast-messages'

/** Snapshot of the picker's target at action start; true while the same Grab session on the same page is on. */
export function grabHoverStillCurrent(
  sessionRef: MutableRefObject<number>,
  mountedRef: MutableRefObject<boolean>
): () => boolean {
  // The session number moves on every exit, intent change and page change, so leaving and re-entering Grab
  // while a read is in flight (A→B→A) still counts as stale.
  const startedSession = sessionRef.current
  return () => mountedRef.current && sessionRef.current === startedSession
}

type OperationToken = ReturnType<GrabModeHook['getOperationToken']>

type GrabShortcut = {
  key: 'c' | 's'
  grabIntent: GrabIntent
  grab: GrabModeHook
  grabPayloadRef: MutableRefObject<BrowserGrabPayload | null>
  toolTargetIdRef: MutableRefObject<string>
  recordFeatureInteraction: (feature: 'browser-grab') => void | Promise<void>
  showGrabToast: ShowGrabToast
  copyGrabScreenshot: (dataUrl: string, payload: BrowserGrabPayload) => void
  /** False once the user left Grab or the page changed; a late hover result is then dropped. */
  isStillCurrent?: () => boolean
}

export function runBrowserGrabActionShortcut(shortcut: GrabShortcut): void {
  const { grabIntent, grab, toolTargetIdRef, isStillCurrent = () => true } = shortcut
  if (grabIntent === 'annotate') {
    return
  }
  const operationToken = grab.getOperationToken()
  const toolTargetId = toolTargetIdRef.current
  if (grab.state === 'confirming') {
    runOnPickedElement(shortcut, isStillCurrent, operationToken, toolTargetId)
  } else {
    // armed/awaiting — extract hovered element via IPC without clicking
    void runOnHoveredElement(shortcut, isStillCurrent, operationToken, toolTargetId)
  }
}

function runOnPickedElement(
  shortcut: GrabShortcut,
  isStillCurrent: () => boolean,
  operationToken: OperationToken,
  toolTargetId: string
): void {
  const { key, grab, grabPayloadRef, showGrabToast } = shortcut
  if (!(grab.contextMenu && key === 'c') && key !== 's') {
    return
  }
  const payload = grabPayloadRef.current
  if (!payload) {
    return
  }
  void grab.transport
    .grabPickedElementPresent({
      browserPageId: toolTargetId,
      selectionId: payload.page.selectionId ?? payload.page.capturedAt,
      interactive: true
    })
    .then((present) => {
      if (!isStillCurrent() || grabPayloadRef.current !== payload) {
        return
      }
      if (present === true) {
        copyFromPayload(shortcut, operationToken, payload)
        grab.rearm()
      } else if (present === false) {
        grab.cancel()
      } else if (present === null) {
        offerRetry(showGrabToast, payload)
      }
    })
    .catch(() => {
      if (isStillCurrent()) {
        offerRetry(showGrabToast, payload)
      }
    })
}

function offerRetry(showGrabToast: ShowGrabToast, payload: BrowserGrabPayload): void {
  showGrabToast(translate('components.ui.dialog.tryAgain', 'Try again'), 'error', payload)
}

async function runOnHoveredElement(
  shortcut: GrabShortcut,
  isStillCurrent: () => boolean,
  operationToken: OperationToken,
  toolTargetId: string
): Promise<void> {
  const { key, grab, showGrabToast } = shortcut
  let result: Awaited<ReturnType<typeof grab.transport.extractHoverPayload>>
  try {
    result = await grab.transport.extractHoverPayload({
      browserPageId: toolTargetId
    })
  } catch {
    // Why: the guest can be destroyed or the IPC channel torn down mid-shortcut; surface it like a miss instead of an unhandled rejection.
    if (isStillCurrent()) {
      showGrabToast(hoverReadFailedGrabToastMessage(), 'error')
    }
    return
  }
  if (!isStillCurrent() || !grab.isCurrentOperationToken(operationToken)) {
    return
  }
  if (!result.ok) {
    showGrabToast(noHoverGrabToastMessage(), 'error')
    return
  }
  const payload = result.payload as BrowserGrabPayload

  // The screenshot crops the picked element by its private pick ID; without one there is nothing to crop.
  const selectionId = payload.page.selectionId
  if (key === 's' && selectionId) {
    try {
      const ssResult = await grab.transport.captureSelectionScreenshot({
        browserPageId: toolTargetId,
        rect: payload.target.rectViewport,
        selectionId
      })
      if (ssResult.ok) {
        payload.screenshot = ssResult.screenshot as BrowserGrabScreenshot
      }
    } catch {
      // Screenshot failure is non-fatal for the copy flow
    }
    if (!isStillCurrent() || !grab.isCurrentOperationToken(operationToken)) {
      return
    }
  }

  copyFromPayload(shortcut, operationToken, payload)
}

function copyFromPayload(
  { key, grab, recordFeatureInteraction, showGrabToast, copyGrabScreenshot }: GrabShortcut,
  operationToken: OperationToken,
  payload: BrowserGrabPayload
): void {
  if (!grab.isCurrentOperationToken(operationToken)) {
    return
  }
  if (key === 'c') {
    copyGrabPayloadText(payload, showGrabToast)
    recordFeatureInteraction('browser-grab')
    return
  }
  const dataUrl = payload.screenshot?.dataUrl
  if (dataUrl?.startsWith('data:image/png;base64,')) {
    recordFeatureInteraction('browser-grab')
    copyGrabScreenshot(dataUrl, payload)
  } else {
    showGrabToast(noScreenshotGrabToastMessage(), 'error', payload)
  }
}
