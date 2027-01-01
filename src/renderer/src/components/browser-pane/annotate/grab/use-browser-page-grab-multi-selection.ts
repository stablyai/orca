import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import type { BrowserDomNavDirection } from '#shared/browser/element-grab/browser-dom-navigation'
import {
  isBrowserAnnotationPageFull,
  type BrowserGrabPayload,
  type GrabIntent
} from '#shared/browser/element-grab/browser-grab-types'
import { browserAnnotationLimitMessage } from '../delivery/browser-annotation-limit-message'
import {
  forgetBrowserOverlayTarget,
  type BrowserOverlayViewport
} from '../../describe-page/browser-annotation-geometry'
import type { ShowGrabToast } from '../../describe-page/browser-page-types'
import {
  removeSelectedPayloadAt,
  replaceSelectedPayloadAt,
  toggleSelectedPayload
} from './browser-multi-selection'
import { copyGrabPayloadsText } from './grab-text-copy'
import {
  cutElementsGrabToastMessage,
  removedElementGrabToastMessage,
  selectedElementsGrabToastMessage,
  selectionLimitGrabToastMessage
} from './grab-toast-messages'
import type { GrabModeHook } from './useGrabMode'

export function useBrowserPageGrabMultiSelection({
  grab,
  grabIntent,
  toolTargetIdRef,
  browserAnnotationsLengthRef,
  pendingAnnotationPayloadRef,
  setPendingAnnotationPayload,
  setBrowserOverlayViewport,
  showGrabToast,
  recordFeatureInteraction
}: {
  grab: GrabModeHook
  grabIntent: GrabIntent
  toolTargetIdRef: MutableRefObject<string>
  browserAnnotationsLengthRef: MutableRefObject<number>
  pendingAnnotationPayloadRef: MutableRefObject<BrowserGrabPayload | null>
  setPendingAnnotationPayload: (payload: BrowserGrabPayload | null) => void
  setBrowserOverlayViewport: Dispatch<SetStateAction<BrowserOverlayViewport>>
  showGrabToast: ShowGrabToast
  recordFeatureInteraction: (
    feature: 'browser-grab' | 'browser-annotations'
  ) => void | Promise<void>
}) {
  const mountedRef = useMountedRef()
  const [selectedPayloads, setSelectedPayloadsState] = useState<BrowserGrabPayload[]>([])
  const selectedPayloadsRef = useRef<BrowserGrabPayload[]>(selectedPayloads)
  const grabStateRef = useRef(grab.state)
  const grabPayloadRef = useRef(grab.payload)
  const lastHandledAdditiveSeqRef = useRef<number>(0)
  const navigateInFlightTokenRef = useRef<number | null>(null)

  const setSelectedPayloads = useCallback(
    (next: BrowserGrabPayload[] | ((current: BrowserGrabPayload[]) => BrowserGrabPayload[])) => {
      const resolved = typeof next === 'function' ? next(selectedPayloadsRef.current) : next
      selectedPayloadsRef.current = resolved
      setSelectedPayloadsState(resolved)
    },
    []
  )

  useLayoutEffect(() => {
    selectedPayloadsRef.current = selectedPayloads
    grabStateRef.current = grab.state
    grabPayloadRef.current = grab.payload
  }, [grab.payload, grab.state, selectedPayloads])

  // Leaving the picker clears accumulated multi-selection so stale boxes never outlive the session.
  if (grab.state === 'idle' && selectedPayloads.length > 0) {
    setSelectedPayloadsState([])
  }

  useEffect(() => {
    const additive = grab.additivePick
    if (!additive || additive.seq === lastHandledAdditiveSeqRef.current) {
      return
    }
    lastHandledAdditiveSeqRef.current = additive.seq
    const outcome = toggleSelectedPayload(selectedPayloadsRef.current, additive.payload)
    setSelectedPayloads(outcome.list)
    recordFeatureInteraction(grabIntent === 'annotate' ? 'browser-annotations' : 'browser-grab')
    if (outcome.action === 'limit') {
      showGrabToast(selectionLimitGrabToastMessage(), 'error', additive.payload)
    } else if (outcome.action === 'removed') {
      showGrabToast(removedElementGrabToastMessage(), 'success', additive.payload)
    } else {
      showGrabToast(
        selectedElementsGrabToastMessage(outcome.list.length),
        'success',
        additive.payload
      )
    }
  }, [grab.additivePick, grabIntent, recordFeatureInteraction, setSelectedPayloads, showGrabToast])

  const activeTargets = useCallback((): BrowserGrabPayload[] => {
    if (selectedPayloadsRef.current.length > 0) {
      return selectedPayloadsRef.current
    }
    if (pendingAnnotationPayloadRef.current) {
      return [pendingAnnotationPayloadRef.current]
    }
    return grab.payload ? [grab.payload] : []
  }, [grab.payload, pendingAnnotationPayloadRef])

  const handleCopySelectedElements = useCallback((): boolean => {
    const targets = activeTargets()
    if (targets.length === 0) {
      return false
    }
    copyGrabPayloadsText(targets, showGrabToast)
    recordFeatureInteraction('browser-grab')
    return true
  }, [activeTargets, recordFeatureInteraction, showGrabToast])

  const handleCutSelectedElements = useCallback((): boolean => {
    const targets = activeTargets()
    if (targets.length === 0) {
      return false
    }
    const cutOperationToken = grab.getOperationToken()
    const cutToolTargetId = toolTargetIdRef.current
    const selectedAtCut = selectedPayloadsRef.current
    const pendingAtCut = pendingAnnotationPayloadRef.current
    const grabPayloadAtCut = grabPayloadRef.current
    copyGrabPayloadsText(
      targets,
      showGrabToast,
      cutElementsGrabToastMessage(targets.length),
      () => {
        // Clipboard IPC is async; skip clearing if the session or selection moved on meanwhile.
        if (
          !mountedRef.current ||
          toolTargetIdRef.current !== cutToolTargetId ||
          grab.getOperationToken() !== cutOperationToken ||
          selectedPayloadsRef.current !== selectedAtCut ||
          pendingAnnotationPayloadRef.current !== pendingAtCut ||
          grabPayloadRef.current !== grabPayloadAtCut
        ) {
          return
        }
        setSelectedPayloads([])
        if (pendingAnnotationPayloadRef.current) {
          pendingAnnotationPayloadRef.current = null
          setPendingAnnotationPayload(null)
        }
        if (grabStateRef.current === 'confirming') {
          grab.rearm()
        }
      }
    )
    recordFeatureInteraction('browser-grab')
    return true
  }, [
    activeTargets,
    grab,
    mountedRef,
    pendingAnnotationPayloadRef,
    recordFeatureInteraction,
    setPendingAnnotationPayload,
    setSelectedPayloads,
    showGrabToast,
    toolTargetIdRef
  ])

  const handleRemoveSelectedElement = useCallback(
    (index: number): void => {
      const current = selectedPayloadsRef.current
      const removedAnchor = index === current.length - 1
      const next = removeSelectedPayloadAt(current, index)
      setSelectedPayloads(next)
      if (pendingAnnotationPayloadRef.current) {
        if (next.length === 0) {
          pendingAnnotationPayloadRef.current = null
          setPendingAnnotationPayload(null)
          if (grab.state === 'confirming') {
            grab.rearm()
          }
        } else {
          const anchor = next.at(-1)!
          pendingAnnotationPayloadRef.current = anchor
          setPendingAnnotationPayload(anchor)
          if (
            removedAnchor &&
            grab.state === 'confirming' &&
            navigateInFlightTokenRef.current === grab.getOperationToken()
          ) {
            grab.rearm()
          }
        }
      }
    },
    [grab, pendingAnnotationPayloadRef, setPendingAnnotationPayload, setSelectedPayloads]
  )

  const handleClearSelectedElements = useCallback((): void => {
    setSelectedPayloads([])
    if (pendingAnnotationPayloadRef.current) {
      pendingAnnotationPayloadRef.current = null
      setPendingAnnotationPayload(null)
      if (grab.state === 'confirming') {
        grab.rearm()
      }
    }
  }, [grab, pendingAnnotationPayloadRef, setPendingAnnotationPayload, setSelectedPayloads])

  const handleNavigateGrabSelection = useCallback(
    (direction: BrowserDomNavDirection): void => {
      const targetId = toolTargetIdRef.current
      if (!targetId || !grab.transport.navigateGrabSelection) {
        return
      }
      const token = grab.getOperationToken()
      const selectedAnchorAtRequest = selectedPayloadsRef.current.at(-1)
      const pendingAtRequest = pendingAnnotationPayloadRef.current
      const grabPayloadAtRequest = grabPayloadRef.current
      // Keep at most one DOM-navigation round trip in flight per grab session so rapid taps
      // cannot pile up serial IPC/RPC waits ahead of page input.
      if (navigateInFlightTokenRef.current === token) {
        return
      }
      navigateInFlightTokenRef.current = token
      void grab.transport
        .navigateGrabSelection({ browserPageId: targetId, direction })
        .then((result) => {
          if (
            !result.ok ||
            !grab.isCurrentOperationToken(token) ||
            Boolean(pendingAnnotationPayloadRef.current) !== Boolean(pendingAtRequest) ||
            selectedPayloadsRef.current.at(-1) !== selectedAnchorAtRequest ||
            (selectedAnchorAtRequest === undefined &&
              pendingAnnotationPayloadRef.current !== pendingAtRequest) ||
            grabPayloadRef.current !== grabPayloadAtRequest
          ) {
            return
          }
          if (grab.state === 'confirming') {
            grabPayloadRef.current = result.payload
            grab.replacePayload(result.payload)
          }
          if (pendingAnnotationPayloadRef.current) {
            const current = selectedPayloadsRef.current
            const nextList =
              current.length > 0
                ? replaceSelectedPayloadAt(current, current.length - 1, result.payload)
                : [result.payload]
            setSelectedPayloads(nextList)
            const anchor = nextList.at(-1) ?? result.payload
            pendingAnnotationPayloadRef.current = anchor
            setPendingAnnotationPayload(anchor)
          }
        })
        .catch(() => {})
        .finally(() => {
          if (navigateInFlightTokenRef.current === token) {
            navigateInFlightTokenRef.current = null
          }
        })
    },
    [
      grab,
      pendingAnnotationPayloadRef,
      setPendingAnnotationPayload,
      setSelectedPayloads,
      toolTargetIdRef
    ]
  )

  const handleOpenPendingFromSelection = useCallback((): void => {
    const selected = selectedPayloadsRef.current
    const anchor = selected.at(-1)
    if (!anchor) {
      return
    }
    if (isBrowserAnnotationPageFull(browserAnnotationsLengthRef.current)) {
      showGrabToast(browserAnnotationLimitMessage(), 'error', anchor)
      return
    }
    pendingAnnotationPayloadRef.current = anchor
    setPendingAnnotationPayload(anchor)
    setBrowserOverlayViewport(forgetBrowserOverlayTarget)
  }, [
    browserAnnotationsLengthRef,
    pendingAnnotationPayloadRef,
    setBrowserOverlayViewport,
    setPendingAnnotationPayload,
    showGrabToast
  ])

  const handlePickMoreElements = useCallback((): void => {
    pendingAnnotationPayloadRef.current = null
    setPendingAnnotationPayload(null)
    if (grab.state === 'confirming') {
      grab.rearm()
    }
  }, [grab, pendingAnnotationPayloadRef, setPendingAnnotationPayload])

  return {
    selectedPayloads,
    selectedPayloadsRef,
    setSelectedPayloads,
    handleOpenPendingFromSelection,
    handlePickMoreElements,
    handleCopySelectedElements,
    handleCutSelectedElements,
    handleRemoveSelectedElement,
    handleClearSelectedElements,
    handleNavigateGrabSelection: grab.transport.navigateGrabSelection
      ? handleNavigateGrabSelection
      : undefined
  }
}
