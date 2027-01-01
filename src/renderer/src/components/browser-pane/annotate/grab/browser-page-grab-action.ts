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

/** The shortcut, and the operation and page it was pressed on. */
type StartedGrabShortcut = Required<GrabShortcut> & {
  operationToken: ReturnType<GrabModeHook['getOperationToken']>
  toolTargetId: string
}

export function runBrowserGrabActionShortcut({
  isStillCurrent = () => true,
  ...shortcut
}: GrabShortcut): void {
  const { grabIntent, grab, toolTargetIdRef } = shortcut
  if (grabIntent === 'annotate') {
    return
  }
  const started: StartedGrabShortcut = {
    ...shortcut,
    isStillCurrent,
    operationToken: grab.getOperationToken(),
    toolTargetId: toolTargetIdRef.current
  }
  if (grab.state === 'confirming') {
    runOnPickedElement(started)
  } else {
    // armed/awaiting — extract hovered element via IPC without clicking
    void runOnHoveredElement(started)
  }
}

function runOnPickedElement(started: StartedGrabShortcut): void {
  const { key, grab, grabPayloadRef, showGrabToast, isStillCurrent, toolTargetId } = started
  if (!(grab.contextMenu && key === 'c') && key !== 's') {
    return
  }
  const payload = grabPayloadRef.current
  if (!payload) {
    return
  }
  const offerRetry = (): void =>
    showGrabToast(translate('components.ui.dialog.tryAgain', 'Try again'), 'error', payload)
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
        copyFromPayload(started, payload)
        grab.rearm()
      } else if (present === false) {
        grab.cancel()
      } else if (present === null) {
        offerRetry()
      }
    })
    .catch(() => {
      if (isStillCurrent()) {
        offerRetry()
      }
    })
}

async function runOnHoveredElement(started: StartedGrabShortcut): Promise<void> {
  const { key, grab, showGrabToast, isStillCurrent, operationToken, toolTargetId } = started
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

  copyFromPayload(started, payload)
}

function copyFromPayload(
  {
    key,
    grab,
    operationToken,
    recordFeatureInteraction,
    showGrabToast,
    copyGrabScreenshot
  }: StartedGrabShortcut,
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
