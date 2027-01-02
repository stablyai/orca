import {
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Image as ImageIcon, MoveHorizontal, Search, ZoomIn, ZoomOut } from 'lucide-react'
import * as pdfjsLib from 'pdfjs-dist'
import type {
  EventBus,
  PDFFindController,
  PDFViewer as PdfJsViewer
} from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import PdfFind from './PdfFind'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePdfViewerFindShortcut } from './use-pdf-viewer-find-shortcut'

import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useTranslate } from '@/i18n/use-translate'
import { createPdfDocumentLoader, type PdfDocumentLoader } from './pdf-document-loader'
import type { EditorTabViewStateOwner } from '@/lib/editor/view-state/editor-view-state-cache'
import { createPdfViewerSession } from './pdf-viewer-session'
import {
  isPdfPageRequestReady,
  isPdfPageRequestReadyForLiveSession,
  pdfPageSessionNonceAfterLoad,
  subscribePdfPageRequests
} from '@/lib/editor/pdf/pdf-page-request'
import { useViewerPendingFocus, type ViewerFocusPane } from '../commands/use-viewer-pending-focus'
import { usePdfFormEditing } from './use-pdf-form-editing'
import {
  applyPdfScalePreference,
  stepPdfScalePreference,
  type PdfScalePreference
} from '@/lib/editor/view-state/pdf-scale-preference'
import {
  readPdfScalePreference,
  writePdfScalePreference
} from '@/lib/editor/view-state/pdf-scale-preference-storage'
import { EditorCommandOwnerContext } from '../commands/editor-command-owner-context'
import { listenForViewerZoomRequests } from '../viewer-viewport/viewer-zoom-request'
import { runSyncWithFinally } from '@/lib/run-with-finally'
import { createPendingPdfPageRequest } from './pdf-pending-page-request'
import { usePdfReaderMovement } from './use-pdf-reader-movement'
import { canReusePdfDocument, type PdfViewerSource } from './pdf-document-source-identity'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

const MIN_SCALE = 0.25
const MAX_SCALE = 5
const SCALE_STEP = 1.25
const SCALE_BOUNDS = { min: MIN_SCALE, max: MAX_SCALE, step: SCALE_STEP }

type PdfViewerProps = {
  /** Base64 bytes, for git blobs, diffs and the web client. */
  content: string
  /** An orca-media URL pdf.js reads by range; wins over `content`. */
  src?: string
  /** The file's size, which pdf.js needs to read `src` by range. */
  byteSize?: number
  fileContentReloadNonce?: number
  filePath: string
  // Persist zoom only with owner-qualified identity; diff/conflict callers must not use a path-only key.
  preferenceKey?: string | null
  // Omit scroll memory for diff/conflict surfaces that can mount several viewers on the same path.
  scrollCacheKey?: string | null
  viewStateOwner?: EditorTabViewStateOwner
  /** The writable tab whose form fields this viewer fills in; without it forms are read-only. */
  editFileId?: string | null
  /** The editor pane this viewer fills; it takes the focus an open hands to that pane. */
  focusPane?: ViewerFocusPane | null
}

export default function PdfViewer(props: PdfViewerProps): JSX.Element {
  const identity = JSON.stringify([
    props.filePath,
    props.preferenceKey ?? null,
    props.scrollCacheKey ?? null,
    props.editFileId ?? null
  ])
  return <PdfDocumentViewer key={identity} {...props} />
}

function PdfDocumentViewer({
  content,
  src,
  byteSize,
  fileContentReloadNonce = 0,
  filePath,
  preferenceKey = null,
  scrollCacheKey = null,
  viewStateOwner,
  editFileId = null,
  focusPane = null
}: PdfViewerProps): JSX.Element {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerDivRef = useRef<HTMLDivElement>(null)
  useViewerPendingFocus(focusPane, containerRef)
  const loaderRef = useRef<PdfDocumentLoader | null>(null)
  const loadedSourceRef = useRef<PdfViewerSource | null>(null)
  const invalidateSource = useCallback(() => {
    loadedSourceRef.current = null
  }, [])
  const {
    attach: attachFormEditing,
    load: loadFormDocument,
    reset: resetFormEditing
  } = usePdfFormEditing(editFileId, rootRef, loaderRef, invalidateSource)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [findFocusRequest, setFindFocusRequest] = useState<number | null>(null)
  const [scale, setScale] = useState(1)
  const keybindings = useAppStoreKey('keybindings')
  const findShortcutLabel = useShortcutLabel('editor.find')
  const isCommandOwner = useContext(EditorCommandOwnerContext)
  const [eventBus, setEventBus] = useState<InstanceType<typeof EventBus> | null>(null)
  const findControllerRef = useRef<InstanceType<typeof PDFFindController> | null>(null)
  const pdfViewerRef = useRef<InstanceType<typeof PdfJsViewer> | null>(null)
  const sessionRef = useRef<ReturnType<typeof createPdfViewerSession> | null>(null)
  const sessionReloadNonceRef = useRef<number | null>(null)
  const loadingReloadNonceRef = useRef(fileContentReloadNonce)
  const pageRequestRef = useRef<ReturnType<typeof createPendingPdfPageRequest> | null>(null)
  // Retain zoom through viewer rebuilds; durable preferences restore it after remount or restart.
  const scalePreferenceRef = useRef<PdfScalePreference>('page-width')

  const filename = useMemo(() => filePath.split(/[/\\]/).pop() || filePath, [filePath])
  const cleanedContent = useMemo(() => content.replace(/\s/g, ''), [content])
  const requestFileId = focusPane?.file.id
  const requestViewStateId = focusPane?.viewStateId
  const isDirty = useAppStoreKey('openFiles', (files) =>
    files.some((file) => file.id === requestFileId && file.isDirty)
  )
  const isDirtyRef = useRef(isDirty)

  useEffect(() => {
    isDirtyRef.current = isDirty
  }, [isDirty])

  const onReaderNavigation = usePdfReaderMovement(
    containerRef,
    requestFileId,
    requestViewStateId,
    pageRequestRef
  )

  useEffect(() => {
    if (!requestFileId || !requestViewStateId) {
      return
    }
    const unsubscribe = subscribePdfPageRequests(requestFileId, requestViewStateId, (original) => {
      pageRequestRef.current?.detach()
      const container = containerRef.current
      if (!container) {
        return
      }
      const pending = createPendingPdfPageRequest(original, container, (request) => {
        if (pageRequestRef.current?.request === request) {
          pageRequestRef.current = null
        }
      })
      pageRequestRef.current = pending
      const { request, complete } = pending
      const session = sessionRef.current
      setFindFocusRequest(null)
      if (!session) {
        return
      }
      session.stopFind()
      if (isPdfPageRequestReadyForLiveSession(request, sessionReloadNonceRef.current, isDirty)) {
        session.requestPage(request, complete)
      }
    })
    return () => {
      unsubscribe()
      pageRequestRef.current?.detach()
      pageRequestRef.current = null
    }
  }, [requestFileId, requestViewStateId, isDirty])

  // All zoom entry points must record preferences so content reloads restore the chosen scale.
  const recordScalePreference = useCallback(
    (preference: PdfScalePreference) => {
      scalePreferenceRef.current = preference
      if (preferenceKey) {
        writePdfScalePreference(preferenceKey, preference)
      }
    },
    [preferenceKey]
  )

  useEffect(() => {
    const container = containerRef.current
    const viewerDiv = viewerDivRef.current
    if (!container || !viewerDiv) {
      return
    }

    setPdfError(null)
    scalePreferenceRef.current = preferenceKey
      ? (readPdfScalePreference(preferenceKey) ?? 'page-width')
      : 'page-width'
    const loader = createPdfDocumentLoader({
      onError: setPdfError,
      display: (doc) => {
        const formDraft = attachFormEditing(doc)
        const session = createPdfViewerSession({
          container,
          viewerDiv,
          doc,
          scrollCacheKey,
          viewStateOwner,
          formsEditable: formDraft !== null,
          getScalePreference: () => scalePreferenceRef.current,
          scaleBounds: SCALE_BOUNDS,
          onScaleChanging: setScale,
          onWheelZoom: recordScalePreference,
          onUserNavigation: onReaderNavigation,
          onLinkNavigation: invalidateSource
        })
        setEventBus(session.eventBus)
        findControllerRef.current = session.findController
        pdfViewerRef.current = session.viewer
        sessionRef.current = session
        sessionReloadNonceRef.current = loadingReloadNonceRef.current
        const pending = pageRequestRef.current
        if (
          pending &&
          isPdfPageRequestReadyForLiveSession(
            pending.request,
            sessionReloadNonceRef.current,
            isDirtyRef.current
          )
        ) {
          session.requestPage(pending.request, pending.complete)
        }
        return () => {
          runSyncWithFinally(
            () => session.dispose(),
            () => {
              setEventBus(null)
              findControllerRef.current = null
              pdfViewerRef.current = null
              sessionRef.current = null
              sessionReloadNonceRef.current = null
              setFindFocusRequest(null)
            }
          )
          return formDraft?.detach()
        }
      }
    })
    loaderRef.current = loader
    return () => {
      loaderRef.current = null
      loadedSourceRef.current = null
      resetFormEditing()
      loader.dispose()
    }
  }, [
    attachFormEditing,
    invalidateSource,
    filePath,
    preferenceKey,
    recordScalePreference,
    onReaderNavigation,
    resetFormEditing,
    scrollCacheKey,
    viewStateOwner
  ])

  useEffect(() => {
    loadingReloadNonceRef.current = fileContentReloadNonce
    const session = sessionRef.current
    const previous = loadedSourceRef.current
    const unchanged = canReusePdfDocument(
      previous,
      { content: cleanedContent, src, byteSize },
      Boolean(session)
    )
    const result = unchanged
      ? 'skipped'
      : loadFormDocument(src ? { url: src, length: byteSize } : { base64: cleanedContent })
    const skipped = result === 'skipped'
    if (result === 'disk') {
      loadedSourceRef.current = { content: cleanedContent, src, byteSize }
    }
    const pending = pageRequestRef.current
    sessionReloadNonceRef.current = pdfPageSessionNonceAfterLoad(
      sessionReloadNonceRef.current,
      fileContentReloadNonce,
      skipped
    )
    if (
      skipped &&
      session &&
      pending &&
      isPdfPageRequestReady(pending.request, sessionReloadNonceRef.current)
    ) {
      session.requestPage(pending.request, pending.complete)
    }
    // Identical bytes still require reload when ownership changes.
  }, [
    byteSize,
    cleanedContent,
    filePath,
    fileContentReloadNonce,
    loadFormDocument,
    preferenceKey,
    scrollCacheKey,
    src
  ])

  const closeFindBar = useCallback(() => {
    eventBus?.dispatch('findbarclose', { source: null })
    setFindFocusRequest(null)
    if (!containerRef.current?.contains(document.activeElement)) {
      containerRef.current?.focus({ preventScroll: true })
    }
  }, [eventBus])

  const handleRootKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (
        findFocusRequest === null ||
        event.key !== 'Escape' ||
        event.repeat ||
        event.defaultPrevented ||
        // Why: there Escape closes the annotation's own popup.
        (event.target instanceof Element && event.target.closest('.annotationLayer')) ||
        isImeOwnedKeyboardEvent(event)
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      closeFindBar()
    },
    [closeFindBar, findFocusRequest]
  )

  const stepZoom = useCallback(
    (direction: 'in' | 'out') => {
      const viewer = pdfViewerRef.current
      if (!viewer) {
        return
      }
      const next = stepPdfScalePreference(viewer.currentScale, direction, SCALE_BOUNDS)
      if (next === null) {
        return
      }
      viewer.currentScale = next
      recordScalePreference(next)
    },
    [recordScalePreference]
  )

  const zoomIn = useCallback(() => stepZoom('in'), [stepZoom])
  const zoomOut = useCallback(() => stepZoom('out'), [stepZoom])

  const zoomReset = useCallback(() => {
    const viewer = pdfViewerRef.current
    if (!viewer) {
      return
    }
    applyPdfScalePreference(viewer, 'page-width', SCALE_BOUNDS)
    recordScalePreference('page-width')
  }, [recordScalePreference])

  useEffect(() => {
    if (!isCommandOwner) {
      return
    }
    return listenForViewerZoomRequests(
      (direction) => (direction === 'reset' ? zoomReset() : stepZoom(direction)),
      rootRef
    )
  }, [isCommandOwner, stepZoom, zoomReset])

  const openFind = useCallback(() => setFindFocusRequest((request) => (request ?? 0) + 1), [])
  usePdfViewerFindShortcut({ rootRef, ownsCommands: isCommandOwner, keybindings, openFind })

  const zoomPercent = Math.round(scale * 100)

  return (
    <div
      ref={rootRef}
      // Why: footer clicks and the zoom limits must keep focus in here, where Escape closes Find.
      tabIndex={-1}
      className="flex h-full min-h-0 flex-col outline-none"
      onKeyDown={handleRootKeyDown}
    >
      <div className="relative flex flex-1 flex-col overflow-hidden">
        <PdfFind focusRequest={findFocusRequest} onClose={closeFindBar} eventBus={eventBus} />
        {/* PDFViewer needs absolute positioning; isolate pdf.js DOM from Preflight with all:revert, then apply layout on the inner container. */}
        <div style={{ all: 'revert' }}>
          <div
            ref={containerRef}
            data-pdf-viewport={focusPane ? '' : undefined}
            // Why: explicit so an open can focus it for PageUp/PageDown; 0 keeps Chromium's scroller Tab stop.
            tabIndex={0}
            style={{
              position: 'absolute',
              inset: '0',
              overflow: 'auto',
              background: 'var(--pdf-viewer-bg, #e4e4e7)'
            }}
            className="isolate scrollbar-editor outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid dark:[--pdf-viewer-bg:#18181b]"
          >
            {/* Below the container's focus outline, which the pages would cover. */}
            <div ref={viewerDivRef} className="pdfViewer relative -z-10" />
          </div>
        </div>
        {pdfError ? (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-8 text-sm text-muted-foreground"
          >
            <ImageIcon size={40} />
            <div>{pdfError}</div>
            <div className="max-w-md break-all text-center text-xs">{filename}</div>
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-4 border-t px-4 py-2 text-xs text-muted-foreground">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="rounded p-1 hover:bg-accent hover:text-foreground aria-disabled:cursor-default aria-disabled:opacity-50"
            onClick={zoomOut}
            aria-disabled={scale <= MIN_SCALE}
            title={t('auto.components.editor.PdfViewer.fa5d096b00', 'Zoom out')}
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            className="rounded p-1 hover:bg-accent hover:text-foreground"
            onClick={zoomReset}
            title={t('auto.components.editor.PdfViewer.c0119616d6', 'Fit to width')}
          >
            <MoveHorizontal size={14} />
          </button>
          <button
            type="button"
            className="rounded p-1 hover:bg-accent hover:text-foreground aria-disabled:cursor-default aria-disabled:opacity-50"
            onClick={zoomIn}
            aria-disabled={scale >= MAX_SCALE}
            title={t('auto.components.editor.PdfViewer.2b6eb1ccd6', 'Zoom in')}
          >
            <ZoomIn size={14} />
          </button>
          <span className="ml-1 tabular-nums">{zoomPercent}%</span>
        </div>
        <button
          type="button"
          className="rounded p-1 hover:bg-accent hover:text-foreground"
          onClick={openFind}
          title={t('auto.components.editor.PdfViewer.069ff59932', 'Find in PDF ({{value0}})', {
            value0: findShortcutLabel
          })}
        >
          <Search size={14} />
        </button>
        <span className="min-w-0 truncate" title={filename}>
          {filename}
        </span>
        <span>{t('auto.components.editor.PdfViewer.3e98d500d2', 'PDF preview')}</span>
      </div>
    </div>
  )
}
