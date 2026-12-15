// @protected-copy scope=file
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type {
  BrowserAnnotationIntent,
  BrowserPageAnnotation
} from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { formatBrowserAnnotationsAsMarkdown } from '../../../../../../shared/browser/annotations/browser-annotation-output'
import { EMPTY_BROWSER_ANNOTATIONS } from '../../describe-page/browser-annotation-geometry'
import { holdNotesForSend, isNoteInFlight } from '@/components/notes/delivery/notes-send-in-flight'
import { useNotesInFlightVersion } from '@/components/notes/delivery/use-notes-in-flight-version'
import { recomputeOn } from '@/lib/recompute-on'
import { appStoreActions } from '@/store/actions'
import { copyBrowserAnnotationsPrompt } from './copy-browser-annotations'

/** The annotations a prompt was built from can still go: unchanged, not already on their way, and their page still showing in this workspace. */
export function browserAnnotationsStillSendable(
  state: {
    browserTabsByWorktree: Readonly<Record<string, readonly { activePageId?: string | null }[]>>
    browserAnnotationsByPageId: Readonly<Record<string, readonly BrowserPageAnnotation[]>>
  },
  worktreeId: string,
  pageId: string,
  sendable: readonly BrowserPageAnnotation[]
): boolean {
  const pageActive = (state.browserTabsByWorktree[worktreeId] ?? []).some(
    (workspace) => workspace.activePageId === pageId
  )
  const current = new Set(state.browserAnnotationsByPageId[pageId])
  return (
    pageActive &&
    sendable.length > 0 &&
    sendable.every((annotation) => current.has(annotation) && !isNoteInFlight(annotation))
  )
}

export type BrowserAnnotationsClearRequest = {
  description: string
  clear: () => Promise<boolean>
}

export function useBrowserPageAnnotationSend({
  browserTabId,
  worktreeId
}: {
  browserTabId: string
  worktreeId: string
}): {
  browserAnnotations: BrowserPageAnnotation[]
  browserAnnotationsPrompt: string
  includePageDetails: boolean
  handleIncludePageDetailsChange: (include: boolean) => void
  browserAnnotationsCopied: boolean
  annotationBannerSendOpen: boolean
  annotationTraySendOpen: boolean
  handleAnnotationBannerSendOpenChange: (open: boolean) => void
  handleAnnotationTraySendOpenChange: (open: boolean) => void
  handleCopyBrowserAnnotations: () => void
  handleClearBrowserAnnotations: () => void
  /** Clear for the annotations on the page right now; ones added before the confirm stay. */
  createBrowserAnnotationsClearRequest: () => BrowserAnnotationsClearRequest
  sendableAnnotationCount: number
  handleDeleteBrowserAnnotation: (annotationId: string) => void
  handleUpdateBrowserAnnotation: (
    annotationId: string,
    comment: string,
    intent: BrowserAnnotationIntent,
    imagePaths: string[]
  ) => void
  handleBrowserAnnotationsSentToAgent: () => void
  handleBrowserAnnotationsHandedOff: (delivered: Promise<unknown>) => void
  canSendBrowserAnnotations: () => boolean
  activeGroupId: string | undefined
} {
  const browserAnnotations = useAppStore(
    (s) => s.browserAnnotationsByPageId[browserTabId] ?? EMPTY_BROWSER_ANNOTATIONS
  )
  const activeGroupId = useAppStore((s) => s.activeGroupIdByWorktree[worktreeId])
  const browserAnnotationsRef = useRef(browserAnnotations)
  const [browserAnnotationsCopied, setBrowserAnnotationsCopied] = useState(false)
  const annotationCopyTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const mountedRef = useRef(true)
  const [includePageDetails, setIncludePageDetails] = useState(false)
  const copyPrompt = useMemo(
    () =>
      formatBrowserAnnotationsAsMarkdown(browserAnnotations, {
        includeDiagnostics: includePageDetails
      }),
    [browserAnnotations, includePageDetails]
  )
  // Annotations another send holds are left out of the next one.
  const inFlightVersion = useNotesInFlightVersion()
  const sendableAnnotations = useMemo(
    () =>
      recomputeOn([inFlightVersion], () =>
        browserAnnotations.filter((annotation) => !isNoteInFlight(annotation))
      ),
    [browserAnnotations, inFlightVersion]
  )
  const browserAnnotationsPrompt = useMemo(
    () =>
      formatBrowserAnnotationsAsMarkdown(sendableAnnotations, {
        includeDiagnostics: includePageDetails
      }),
    [sendableAnnotations, includePageDetails]
  )
  const openAgentSendPopoverTargetMode = appStoreActions.openAgentSendPopoverTargetMode
  const closeAgentSendPopoverTargetMode = appStoreActions.closeAgentSendPopoverTargetMode
  const activeAgentSendTargetModeId = useAppStore((s) => s.agentSendPopoverTargetMode?.id ?? null)
  const annotationBannerSendModeId = `browser-annotations:${browserTabId}:banner`
  const annotationTraySendModeId = `browser-annotations:${browserTabId}:tray`
  const annotationBannerSendOpen = activeAgentSendTargetModeId === annotationBannerSendModeId
  const annotationTraySendOpen = activeAgentSendTargetModeId === annotationTraySendModeId
  const deleteBrowserPageAnnotation = appStoreActions.deleteBrowserPageAnnotation
  const updateBrowserPageAnnotation = appStoreActions.updateBrowserPageAnnotation
  const clearBrowserPageAnnotations = appStoreActions.clearBrowserPageAnnotations
  const removeDeliveredBrowserPageAnnotations =
    appStoreActions.removeDeliveredBrowserPageAnnotations
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useLayoutEffect(() => {
    browserAnnotationsRef.current = browserAnnotations
  }, [browserAnnotations])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimeout(annotationCopyTimerRef.current)
    }
  }, [])

  const handleCopyBrowserAnnotations = useCallback((): void => {
    if (!copyPrompt) {
      return
    }
    void copyBrowserAnnotationsPrompt(copyPrompt, () => {
      recordFeatureInteraction('browser-annotations')
      if (!mountedRef.current || browserAnnotationsRef.current.length === 0) {
        return
      }
      clearTimeout(annotationCopyTimerRef.current)
      setBrowserAnnotationsCopied(true)
      annotationCopyTimerRef.current = setTimeout(() => setBrowserAnnotationsCopied(false), 1400)
    })
  }, [copyPrompt, recordFeatureInteraction])

  const handleBrowserAnnotationsSentToAgent = useCallback((): void => {
    recordFeatureInteraction('browser-annotations-sent-to-agent')
    removeDeliveredBrowserPageAnnotations(browserTabId, sendableAnnotations)
  }, [
    sendableAnnotations,
    browserTabId,
    recordFeatureInteraction,
    removeDeliveredBrowserPageAnnotations
  ])

  const handleBrowserAnnotationsHandedOff = useCallback(
    (delivered: Promise<unknown>): void =>
      holdNotesForSend(sendableAnnotations, delivered, handleBrowserAnnotationsSentToAgent),
    [handleBrowserAnnotationsSentToAgent, sendableAnnotations]
  )

  const handleClearBrowserAnnotations = useCallback((): void => {
    if (browserAnnotationsRef.current.length === 0) {
      return
    }
    clearTimeout(annotationCopyTimerRef.current)
    setBrowserAnnotationsCopied(false)
    recordFeatureInteraction('browser-annotations')
    clearBrowserPageAnnotations(browserTabId)
  }, [browserTabId, clearBrowserPageAnnotations, recordFeatureInteraction])

  const createBrowserAnnotationsClearRequest = useCallback((): BrowserAnnotationsClearRequest => {
    const ids = new Set(browserAnnotationsRef.current.map((annotation) => annotation.id))
    return {
      description: translate(
        'components.notes.sendButton.clearPageNotes',
        'Clear {{count}} notes from this page?',
        { count: ids.size, defaultValue_one: 'Clear {{count}} note from this page?' }
      ),
      clear: async () => {
        // Match by id on the current list, so an annotation edited since is still cleared.
        removeDeliveredBrowserPageAnnotations(
          browserTabId,
          browserAnnotationsRef.current.filter((annotation) => ids.has(annotation.id))
        )
        recordFeatureInteraction('browser-annotations')
        return true
      }
    }
  }, [browserTabId, recordFeatureInteraction, removeDeliveredBrowserPageAnnotations])

  // Why one check for every route: the inline menu and the sidebar picker both dispatch a prompt built
  // earlier; refuse it once an annotation changed, is already on its way, or the page left this workspace.
  const canSendBrowserAnnotations = useCallback(
    (): boolean =>
      browserAnnotationsStillSendable(
        useAppStore.getState(),
        worktreeId,
        browserTabId,
        sendableAnnotations
      ),
    [browserTabId, sendableAnnotations, worktreeId]
  )

  const openAnnotationSendTargetMode = useCallback(
    (modeId: string, prompt: string): void => {
      openAgentSendPopoverTargetMode({
        id: modeId,
        worktreeId,
        source: 'browser-annotations',
        prompt,
        label: translate(
          'auto.components.browser.pane.BrowserPane.27d863542c',
          'Browser annotations'
        ),
        launchSource: 'notes_send',
        canSendPrompt: canSendBrowserAnnotations,
        onPromptDelivered: handleBrowserAnnotationsSentToAgent,
        onPromptHandedOff: handleBrowserAnnotationsHandedOff
      })
    },
    [
      canSendBrowserAnnotations,
      handleBrowserAnnotationsSentToAgent,
      handleBrowserAnnotationsHandedOff,
      openAgentSendPopoverTargetMode,
      worktreeId
    ]
  )

  const handleAnnotationSendOpenChange = useCallback(
    (modeId: string, open: boolean): void => {
      if (open) {
        // Every annotation may already be on its way: there is nothing to send.
        if (!browserAnnotationsPrompt) {
          return
        }
        openAnnotationSendTargetMode(modeId, browserAnnotationsPrompt)
      } else {
        closeAgentSendPopoverTargetMode(modeId)
      }
    },
    [browserAnnotationsPrompt, closeAgentSendPopoverTargetMode, openAnnotationSendTargetMode]
  )

  const handleIncludePageDetailsChange = useCallback(
    (include: boolean): void => {
      setIncludePageDetails(include)
      const openModeId =
        annotationBannerSendOpen || annotationTraySendOpen ? activeAgentSendTargetModeId : null
      // The sidebar agent picker holds the prompt it was opened with.
      if (openModeId && sendableAnnotations.length > 0) {
        openAnnotationSendTargetMode(
          openModeId,
          formatBrowserAnnotationsAsMarkdown(sendableAnnotations, { includeDiagnostics: include })
        )
      }
    },
    [
      activeAgentSendTargetModeId,
      annotationBannerSendOpen,
      annotationTraySendOpen,
      openAnnotationSendTargetMode,
      sendableAnnotations
    ]
  )

  const handleAnnotationBannerSendOpenChange = useCallback(
    (open: boolean): void => handleAnnotationSendOpenChange(annotationBannerSendModeId, open),
    [annotationBannerSendModeId, handleAnnotationSendOpenChange]
  )

  const handleAnnotationTraySendOpenChange = useCallback(
    (open: boolean): void => handleAnnotationSendOpenChange(annotationTraySendModeId, open),
    [annotationTraySendModeId, handleAnnotationSendOpenChange]
  )

  useEffect(
    () => () => {
      closeAgentSendPopoverTargetMode(annotationBannerSendModeId)
      closeAgentSendPopoverTargetMode(annotationTraySendModeId)
    },
    [annotationBannerSendModeId, annotationTraySendModeId, closeAgentSendPopoverTargetMode]
  )

  const handleDeleteBrowserAnnotation = useCallback(
    (annotationId: string): void => {
      if (browserAnnotationsRef.current.length === 1) {
        clearTimeout(annotationCopyTimerRef.current)
        setBrowserAnnotationsCopied(false)
      }
      deleteBrowserPageAnnotation(browserTabId, annotationId)
      recordFeatureInteraction('browser-annotations')
    },
    [browserTabId, deleteBrowserPageAnnotation, recordFeatureInteraction]
  )

  const handleUpdateBrowserAnnotation = useCallback(
    (
      annotationId: string,
      comment: string,
      intent: BrowserAnnotationIntent,
      imagePaths: string[]
    ): void => {
      updateBrowserPageAnnotation(browserTabId, annotationId, { comment, intent, imagePaths })
      recordFeatureInteraction('browser-annotations')
    },
    [browserTabId, recordFeatureInteraction, updateBrowserPageAnnotation]
  )

  return {
    browserAnnotations,
    browserAnnotationsPrompt,
    includePageDetails,
    handleIncludePageDetailsChange,
    browserAnnotationsCopied,
    annotationBannerSendOpen,
    annotationTraySendOpen,
    handleAnnotationBannerSendOpenChange,
    handleAnnotationTraySendOpenChange,
    handleCopyBrowserAnnotations,
    handleClearBrowserAnnotations,
    createBrowserAnnotationsClearRequest,
    sendableAnnotationCount: sendableAnnotations.length,
    handleDeleteBrowserAnnotation,
    handleUpdateBrowserAnnotation,
    handleBrowserAnnotationsSentToAgent,
    handleBrowserAnnotationsHandedOff,
    canSendBrowserAnnotations,
    activeGroupId
  }
}
