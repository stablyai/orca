import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  isBrowserAnnotationPageFull,
  type BrowserAnnotationIntent,
  type BrowserGrabPayload,
  type GrabIntent
} from '#shared/browser/element-grab/browser-grab-types'
import { copyGrabPayloadsText, copyGrabPayloadText } from './grab-text-copy'
import { addSelectedPayload } from './browser-multi-selection'
import { useBrowserPageGrabMultiSelection } from './use-browser-page-grab-multi-selection'
import { browserAnnotationLimitMessage } from '../delivery/browser-annotation-limit-message'
import {
  createBrowserAnnotationId,
  createBrowserAnnotationPayload,
  DEFAULT_BROWSER_ANNOTATION_PRIORITY,
  forgetBrowserOverlayTarget,
  type BrowserOverlayViewport
} from '../../describe-page/browser-annotation-geometry'
import { useGrabToastState } from './grab-toast-anchor'
import { useBrowserPageAnnotationViewportTracking } from '../viewport/use-browser-page-annotation-viewport-tracking'
import { grabHoverStillCurrent, runBrowserGrabActionShortcut } from './browser-page-grab-action'
import { annotationAddedGrabToastMessage, copiedGrabToastMessage } from './grab-toast-messages'
import { useGrabScreenshotCopy } from '../capture/use-grab-screenshot-copy'
import { useGrabCopyHandlers } from './use-grab-copy-handlers'
import type {
  BrowserPageGrabAnnotations,
  BrowserPageGrabAnnotationsOptions
} from '../../describe-page/browser-page-types'
import { appStoreActions } from '@/store/actions'

export function useBrowserPageGrabAnnotations({
  browserTabId,
  toolTargetId = browserTabId,
  isActive,
  grab,
  containerRef,
  trackingContainer,
  trackingScroller,
  guestSurfaceRef,
  setBrowserOverlayViewport,
  browserAnnotationsLength,
  overlayViewport
}: BrowserPageGrabAnnotationsOptions & {
  overlayViewport?: BrowserOverlayViewport
}): BrowserPageGrabAnnotations {
  const mountedRef = useMountedRef()
  const toolTargetIdRef = useRef(toolTargetId)
  const [grabIntent, setGrabIntent] = useState<GrabIntent>('copy')
  const grabIntentRef = useRef(grabIntent)
  const [pendingAnnotationPayload, setPendingAnnotationPayload] =
    useState<BrowserGrabPayload | null>(null)
  const pendingAnnotationPayloadRef = useRef<BrowserGrabPayload | null>(null)
  const grabSessionRef = useRef(0)
  const grabIdle = grab.state === 'idle'
  const { claimGrabToast, copyGrabScreenshot } = useGrabScreenshotCopy()
  useLayoutEffect(() => {
    grabSessionRef.current += 1
    // A screenshot copy still writing to the clipboard belongs to the session it started in; its toast is stale now.
    claimGrabToast()
  }, [claimGrabToast, grabIdle, grabIntent, toolTargetId])
  // Every way out of picking (Done, Esc, the toolbar, navigation) ends here: an unsaved comment card can't outlive it.
  if (grab.state === 'idle' && pendingAnnotationPayload !== null) {
    setPendingAnnotationPayload(null)
  }
  const grabRef = useRef(grab)
  const grabPayloadRef = useRef(grab.payload)
  const browserAnnotationsLengthRef = useRef(browserAnnotationsLength)

  useLayoutEffect(() => {
    browserAnnotationsLengthRef.current = browserAnnotationsLength
    toolTargetIdRef.current = toolTargetId
    grabIntentRef.current = grabIntent
    pendingAnnotationPayloadRef.current = pendingAnnotationPayload
    grabRef.current = grab
    grabPayloadRef.current = grab.payload
  }, [browserAnnotationsLength, grab, grabIntent, pendingAnnotationPayload, toolTargetId])
  // Why: Radix fires onOpenChange(false) before onSelect, so this flag lets onOpenChange skip the rearm that would clear the payload first.
  const grabMenuActionTakenRef = useRef(false)
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const addBrowserPageAnnotation = appStoreActions.addBrowserPageAnnotation

  const { clearGrabToast, showGrabToast, showGrabScreenshotToast, ...toastState } =
    useGrabToastState({
      mountedRef,
      containerRef,
      guestSurfaceRef,
      grabRef,
      grabIntentRef,
      pendingAnnotationPayloadRef,
      claimGrabToast,
      scroller:
        trackingScroller ??
        containerRef.current?.querySelector<HTMLDivElement>('[data-browser-page-scroller]') ??
        null,
      overlayViewport,
      setBrowserOverlayViewport
    })

  const multiSelection = useBrowserPageGrabMultiSelection({
    grab,
    grabIntent,
    toolTargetIdRef,
    browserAnnotationsLengthRef,
    pendingAnnotationPayloadRef,
    setPendingAnnotationPayload,
    setBrowserOverlayViewport,
    showGrabToast,
    recordFeatureInteraction
  })
  const {
    selectedPayloads,
    selectedPayloadsRef,
    setSelectedPayloads,
    handleCopySelectedElements,
    ...restMultiSelection
  } = multiSelection

  // The picker supports clipboard copying and independently dismissible annotation drafts.
  useEffect(() => {
    if (grab.state !== 'confirming' || !grab.payload) {
      return
    }
    if (grabIntent === 'annotate') {
      // The store refuses notes past the cap, so say so before the user writes one.
      if (
        grabPayloadRef.current === grab.payload &&
        isBrowserAnnotationPageFull(browserAnnotationsLengthRef.current)
      ) {
        showGrabToast(browserAnnotationLimitMessage(), 'error', grab.payload)
        return
      }
      // Loading may cancel the selection before React accepts this pending snapshot.
      const matched = grabPayloadRef.current === grab.payload
      if (matched) {
        const nextSelection =
          selectedPayloadsRef.current.length > 0
            ? addSelectedPayload(selectedPayloadsRef.current, grab.payload).list
            : [grab.payload]
        setSelectedPayloads(nextSelection)
      }
      setPendingAnnotationPayload(() => (matched ? grab.payload : null))
      // The live box measured for the previous selection must not place this one's card.
      setBrowserOverlayViewport(forgetBrowserOverlayTarget)
      return
    }
    if (!grab.contextMenu) {
      if (selectedPayloadsRef.current.length > 0) {
        const nextSelection = addSelectedPayload(selectedPayloadsRef.current, grab.payload).list
        setSelectedPayloads(nextSelection)
        copyGrabPayloadsText(nextSelection, showGrabToast)
      } else {
        copyGrabPayloadText(grab.payload, showGrabToast)
      }
      recordFeatureInteraction('browser-grab')
    }
  }, [
    grab.state,
    grab.payload,
    grab.contextMenu,
    grabIntent,
    recordFeatureInteraction,
    selectedPayloadsRef,
    setBrowserOverlayViewport,
    setSelectedPayloads,
    showGrabToast
  ])

  useBrowserPageAnnotationViewportTracking({
    isActive,
    pendingAnnotation: pendingAnnotationPayload,
    annotationCount: browserAnnotationsLength,
    container: trackingContainer ?? containerRef.current,
    scroller:
      trackingScroller ??
      containerRef.current?.querySelector<HTMLDivElement>('[data-browser-page-scroller]') ??
      null,
    setBrowserOverlayViewport
  })

  const startGrabIntent = useCallback(
    (nextIntent: GrabIntent): void => {
      recordFeatureInteraction('browser-grab')
      if (nextIntent === 'annotate') {
        recordFeatureInteraction('browser-annotations')
      }
      if (grabIntent !== nextIntent) {
        // The last tool's feedback (and the rearm its timer would do) must not land on the new tool's pick.
        clearGrabToast()
      }
      if (grab.state === 'confirming' && grabIntent !== nextIntent) {
        pendingAnnotationPayloadRef.current = null
        setPendingAnnotationPayload(null)
        setGrabIntent(nextIntent)
        grab.rearm()
        return
      }
      setGrabIntent(nextIntent)
      if (nextIntent === 'copy') {
        setPendingAnnotationPayload(null)
      }
      if (grab.state === 'idle' || grab.state === 'error' || grabIntent === nextIntent) {
        grab.toggle()
      }
    },
    [clearGrabToast, grab, grabIntent, recordFeatureInteraction]
  )

  // C / S copy the hovered element without clicking: extract via IPC while armed/awaiting, else use the captured payload.
  const handleGrabActionShortcut = useCallback(
    (key: 'c' | 's'): void => {
      if (key === 'c' && selectedPayloadsRef.current.length > 0) {
        handleCopySelectedElements()
        return
      }
      runBrowserGrabActionShortcut({
        // A hover read resolves later; drop it if the user left Grab or the page changed meanwhile.
        isStillCurrent: grabHoverStillCurrent(grabSessionRef, mountedRef),
        key,
        grabIntent,
        grab,
        grabPayloadRef,
        toolTargetIdRef,
        recordFeatureInteraction,
        showGrabToast,
        copyGrabScreenshot: (dataUrl, payload) =>
          copyGrabScreenshot(dataUrl, (copied) => showGrabScreenshotToast(copied, payload))
      })
    },
    [
      copyGrabScreenshot,
      grab,
      grabIntent,
      handleCopySelectedElements,
      mountedRef,
      recordFeatureInteraction,
      selectedPayloadsRef,
      showGrabScreenshotToast,
      showGrabToast
    ]
  )

  const { handleGrabCopy, handleGrabCopyScreenshot } = useGrabCopyHandlers({
    grab,
    grabPayloadRef,
    grabMenuActionTakenRef,
    recordFeatureInteraction,
    showGrabToast,
    showGrabScreenshotToast,
    copyGrabScreenshot,
    copiedMessage: copiedGrabToastMessage
  })

  const handleAddBrowserAnnotation = useCallback(
    (comment: string, intent: BrowserAnnotationIntent, imagePaths: string[] = []): void => {
      const selected =
        selectedPayloadsRef.current.length > 0
          ? selectedPayloadsRef.current
          : pendingAnnotationPayloadRef.current
            ? [pendingAnnotationPayloadRef.current]
            : []
      const primary = selected[0]
      if (!primary) {
        return
      }
      const additionalPayloads = selected.slice(1).map(createBrowserAnnotationPayload)
      addBrowserPageAnnotation({
        id: createBrowserAnnotationId(),
        browserPageId: browserTabId,
        comment,
        intent,
        priority: DEFAULT_BROWSER_ANNOTATION_PRIORITY,
        createdAt: new Date().toISOString(),
        payload: createBrowserAnnotationPayload(primary),
        ...(additionalPayloads.length > 0 ? { additionalPayloads } : {}),
        ...(imagePaths.length > 0 ? { imagePaths } : {})
      })
      recordFeatureInteraction('browser-annotations')
      pendingAnnotationPayloadRef.current = null
      setPendingAnnotationPayload(null)
      setSelectedPayloads([])
      showGrabToast(annotationAddedGrabToastMessage(), 'success', selected.at(-1))
      grab.rearm()
    },
    [
      addBrowserPageAnnotation,
      browserTabId,
      grab,
      recordFeatureInteraction,
      selectedPayloadsRef,
      setSelectedPayloads,
      showGrabToast
    ]
  )

  const handleCancelPendingBrowserAnnotation = useCallback((): void => {
    pendingAnnotationPayloadRef.current = null
    setPendingAnnotationPayload(null)
    setSelectedPayloads([])
    if (grabIntent === 'annotate' && grab.state === 'confirming') {
      grab.rearm()
    }
  }, [grab, grabIntent, setSelectedPayloads])

  const cancelPendingBrowserCapture = useCallback((): void => {
    clearGrabToast()
    grabRef.current.cancel()
    pendingAnnotationPayloadRef.current = null
    grabPayloadRef.current = null
    setPendingAnnotationPayload(null)
    setSelectedPayloads([])
  }, [clearGrabToast, setSelectedPayloads])

  return {
    grabIntent,
    startGrabIntent,
    pendingAnnotationPayload,
    setPendingAnnotationPayload,
    selectedPayloads,
    handleCopySelectedElements,
    ...restMultiSelection,
    ...toastState,
    copyGrabScreenshot,
    handleGrabCopy,
    handleGrabCopyScreenshot,
    grabMenuActionTakenRef,
    handleAddBrowserAnnotation,
    handleCancelPendingBrowserAnnotation,
    cancelPendingBrowserCapture,
    handleGrabActionShortcut
  }
}
