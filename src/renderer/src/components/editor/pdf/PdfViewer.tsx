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
import { Image as ImageIcon } from 'lucide-react'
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
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import { createPdfDocumentLoader, type PdfDocumentLoader } from './pdf-document-loader'
import { canExportPdfDocument } from './pdf-document-actions'
import { PdfViewerFooter } from './PdfViewerFooter'
import type { EditorTabViewStateOwner } from '@/lib/editor/view-state/editor-view-state-cache'
import { createPdfViewerSession } from './pdf-viewer-session'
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
  /** Runtime source for opening the PDF in the OS default app. */
  source?: RuntimeFileReadArgs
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
  filePath,
  preferenceKey = null,
  scrollCacheKey = null,
  viewStateOwner,
  editFileId = null,
  focusPane = null,
  source
}: PdfViewerProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerDivRef = useRef<HTMLDivElement>(null)
  useViewerPendingFocus(focusPane, containerRef)
  const loaderRef = useRef<PdfDocumentLoader | null>(null)
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null)
  const {
    attach: attachFormEditing,
    load: loadFormDocument,
    reset: resetFormEditing
  } = usePdfFormEditing(editFileId, rootRef, loaderRef)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [pdfReady, setPdfReady] = useState(false)
  const [findFocusRequest, setFindFocusRequest] = useState<number | null>(null)
  const [scale, setScale] = useState(1)
  const keybindings = useAppStoreKey('keybindings')
  const hasUnsavedEdits = useAppStoreKey('openFiles', (files) =>
    Boolean(editFileId && files.some((file) => file.id === editFileId && file.isDirty))
  )
  const findShortcutLabel = useShortcutLabel('editor.find')
  const isCommandOwner = useContext(EditorCommandOwnerContext)
  const [eventBus, setEventBus] = useState<InstanceType<typeof EventBus> | null>(null)
  const findControllerRef = useRef<InstanceType<typeof PDFFindController> | null>(null)
  const pdfViewerRef = useRef<InstanceType<typeof PdfJsViewer> | null>(null)
  // Retain zoom through viewer rebuilds; durable preferences restore it after remount or restart.
  const scalePreferenceRef = useRef<PdfScalePreference>('page-width')

  const filename = useMemo(() => filePath.split(/[/\\]/).pop() || filePath, [filePath])
  const cleanedContent = useMemo(() => content.replace(/\s/g, ''), [content])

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
    setPdfReady(false)
    pdfDocRef.current = null
    scalePreferenceRef.current = preferenceKey
      ? (readPdfScalePreference(preferenceKey) ?? 'page-width')
      : 'page-width'
    const loader = createPdfDocumentLoader({
      onError: (message) => {
        if (message !== null) {
          pdfDocRef.current = null
          setPdfReady(false)
        }
        setPdfError(message)
      },
      display: (doc) => {
        pdfDocRef.current = doc
        setPdfReady(true)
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
          onWheelZoom: recordScalePreference
        })
        setEventBus(session.eventBus)
        findControllerRef.current = session.findController
        pdfViewerRef.current = session.viewer
        return () => {
          runSyncWithFinally(
            () => session.dispose(),
            () => {
              pdfDocRef.current = null
              setPdfReady(false)
              setEventBus(null)
              findControllerRef.current = null
              pdfViewerRef.current = null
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
      pdfDocRef.current = null
      setPdfReady(false)
      resetFormEditing()
      loader.dispose()
    }
  }, [
    attachFormEditing,
    filePath,
    preferenceKey,
    recordScalePreference,
    resetFormEditing,
    scrollCacheKey,
    viewStateOwner
  ])

  useEffect(() => {
    loadFormDocument(src ? { url: src, length: byteSize } : { base64: cleanedContent })
    // Identical bytes still require reload when ownership changes.
  }, [byteSize, cleanedContent, filePath, loadFormDocument, preferenceKey, scrollCacheKey, src])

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
  const getDocument = useCallback(() => pdfDocRef.current, [])
  usePdfViewerFindShortcut({ rootRef, ownsCommands: isCommandOwner, keybindings, openFind })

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
      <PdfViewerFooter
        filename={filename}
        scale={scale}
        minScale={MIN_SCALE}
        maxScale={MAX_SCALE}
        findShortcutLabel={findShortcutLabel}
        canExportBytes={canExportPdfDocument({ pdfReady, pdfError })}
        getDocument={getDocument}
        hasUnsavedEdits={hasUnsavedEdits}
        source={source}
        onZoomOut={zoomOut}
        onZoomReset={zoomReset}
        onZoomIn={zoomIn}
        onOpenFind={openFind}
      />
    </div>
  )
}
