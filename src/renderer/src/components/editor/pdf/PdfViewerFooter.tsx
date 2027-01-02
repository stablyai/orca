import { type JSX, useCallback, useState } from 'react'
import {
  Download,
  ExternalLink,
  MoveHorizontal,
  Printer,
  Search,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { toast } from 'sonner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate } from '@/i18n/use-translate'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import {
  isClientLocalRuntimeFile,
  openRuntimeFileWithDefaultApp,
  opensRuntimeFileInPlace
} from '@/runtime/files/reads/runtime-file-default-app-open'
import { showWslHostFileOpenFailedToast } from '@/runtime/files/reads/runtime-file-wsl-host-open'
import {
  getPdfDocumentBytes,
  printPdfBytes,
  runBusyAction,
  savePdfBytes
} from './pdf-document-actions'

function PdfFooterZoomControls({
  scale,
  minScale,
  maxScale,
  findShortcutLabel,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onOpenFind
}: {
  scale: number
  minScale: number
  maxScale: number
  findShortcutLabel: string
  onZoomOut: () => void
  onZoomReset: () => void
  onZoomIn: () => void
  onOpenFind: () => void
}): JSX.Element {
  const t = useTranslate()
  const zoomPercent = Math.round(scale * 100)
  return (
    <>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          className="rounded p-1 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-default aria-disabled:opacity-50"
          onClick={onZoomOut}
          aria-disabled={scale <= minScale}
          aria-label={t('auto.components.editor.PdfViewer.fa5d096b00', 'Zoom out')}
          title={t('auto.components.editor.PdfViewer.fa5d096b00', 'Zoom out')}
        >
          <ZoomOut size={14} />
        </button>
        <button
          type="button"
          className="rounded p-1 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onZoomReset}
          aria-label={t('auto.components.editor.PdfViewer.c0119616d6', 'Fit to width')}
          title={t('auto.components.editor.PdfViewer.c0119616d6', 'Fit to width')}
        >
          <MoveHorizontal size={14} />
        </button>
        <button
          type="button"
          className="rounded p-1 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-default aria-disabled:opacity-50"
          onClick={onZoomIn}
          aria-disabled={scale >= maxScale}
          aria-label={t('auto.components.editor.PdfViewer.2b6eb1ccd6', 'Zoom in')}
          title={t('auto.components.editor.PdfViewer.2b6eb1ccd6', 'Zoom in')}
        >
          <ZoomIn size={14} />
        </button>
        <span className="ml-1 tabular-nums">{zoomPercent}%</span>
      </div>
      <button
        type="button"
        className="shrink-0 rounded p-1 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onOpenFind}
        aria-label={t('auto.components.editor.PdfViewer.069ff59932', 'Find in PDF ({{value0}})', {
          value0: findShortcutLabel
        })}
        title={t('auto.components.editor.PdfViewer.069ff59932', 'Find in PDF ({{value0}})', {
          value0: findShortcutLabel
        })}
      >
        <Search size={14} />
      </button>
    </>
  )
}

export function PdfViewerFooter({
  filename,
  scale,
  minScale,
  maxScale,
  findShortcutLabel,
  canExportBytes,
  getDocument,
  hasUnsavedEdits = false,
  source,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onOpenFind
}: {
  filename: string
  scale: number
  minScale: number
  maxScale: number
  findShortcutLabel: string
  canExportBytes: boolean
  getDocument: () => PDFDocumentProxy | null
  hasUnsavedEdits?: boolean
  source?: RuntimeFileReadArgs
  onZoomOut: () => void
  onZoomReset: () => void
  onZoomIn: () => void
  onOpenFind: () => void
}): JSX.Element {
  const t = useTranslate()
  const [printing, setPrinting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [openingDefault, setOpeningDefault] = useState(false)

  const showOpenDefault = Boolean(source) && !isPairedWebClientWindow()
  const opensInPlace = source ? opensRuntimeFileInPlace(source) : false
  const openDefaultLabel = opensInPlace
    ? t('auto.components.editor.BinaryFileDefaultAppButton.open', 'Open with default app')
    : t('auto.components.editor.BinaryFileDefaultAppButton.downloadOpen', 'Download & open')
  const openDefaultTitle = hasUnsavedEdits
    ? t(
        'auto.components.editor.PdfViewer.saveBeforeDefaultApp',
        'Save changes before opening in default app'
      )
    : openDefaultLabel

  const handlePrint = useCallback(() => {
    void runBusyAction(setPrinting, async () => {
      try {
        const bytes = await getPdfDocumentBytes(getDocument())
        if (!bytes) {
          toast.error(t('auto.components.editor.PdfViewer.printFailed', 'Could not print PDF'))
          return
        }
        await printPdfBytes(bytes)
      } catch {
        toast.error(t('auto.components.editor.PdfViewer.printFailed', 'Could not print PDF'))
      }
    })
  }, [getDocument, t])

  const handleSave = useCallback(() => {
    void runBusyAction(setSaving, async () => {
      try {
        const bytes = await getPdfDocumentBytes(getDocument())
        if (!bytes) {
          toast.error(t('auto.components.editor.PdfViewer.saveFailed', 'Could not save PDF'))
          return
        }
        savePdfBytes(bytes, filename)
      } catch {
        toast.error(t('auto.components.editor.PdfViewer.saveFailed', 'Could not save PDF'))
      }
    })
  }, [filename, getDocument, t])

  const handleOpenDefaultApp = useCallback(() => {
    if (!source) {
      return
    }
    void runBusyAction(setOpeningDefault, async () => {
      try {
        const opened = await openRuntimeFileWithDefaultApp(source)
        if (!opened) {
          toast.error(
            t(
              'auto.components.editor.BinaryFileDefaultAppButton.openFailed',
              'No app on this computer opened this file.'
            )
          )
        }
      } catch (error) {
        if (opensRuntimeFileInPlace(source) && !isClientLocalRuntimeFile(source)) {
          showWslHostFileOpenFailedToast(error, filename)
        } else {
          toast.error(
            extractIpcErrorMessage(
              error,
              t(
                'auto.components.editor.BinaryFileDefaultAppButton.downloadFailed',
                "Failed to download '{{value0}}'.",
                { value0: filename }
              )
            )
          )
        }
      }
    })
  }, [filename, source, t])

  return (
    <div
      role="toolbar"
      aria-label={t('auto.components.editor.PdfViewer.3e98d500d2', 'PDF preview')}
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t px-4 py-2 text-xs text-muted-foreground"
    >
      <PdfFooterZoomControls
        scale={scale}
        minScale={minScale}
        maxScale={maxScale}
        findShortcutLabel={findShortcutLabel}
        onZoomOut={onZoomOut}
        onZoomReset={onZoomReset}
        onZoomIn={onZoomIn}
        onOpenFind={onOpenFind}
      />
      <span className="min-w-0 flex-1 truncate" title={filename}>
        {filename}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded px-2 py-1 font-medium text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          onClick={handlePrint}
          disabled={!canExportBytes || printing}
          aria-label={t('auto.components.editor.PdfViewer.print', 'Print')}
          title={t('auto.components.editor.PdfViewer.print', 'Print')}
        >
          <Printer size={14} aria-hidden="true" />
          <span>{t('auto.components.editor.PdfViewer.print', 'Print')}</span>
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          onClick={handleSave}
          disabled={!canExportBytes || saving}
          aria-label={t('auto.components.editor.PdfViewer.save', 'Save PDF')}
          title={t('auto.components.editor.PdfViewer.save', 'Save PDF')}
        >
          <Download size={14} aria-hidden="true" />
          <span>{t('auto.components.editor.PdfViewer.saveShort', 'Save')}</span>
        </button>
        {showOpenDefault ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            onClick={handleOpenDefaultApp}
            disabled={openingDefault || hasUnsavedEdits}
            aria-label={openDefaultTitle}
            title={openDefaultTitle}
          >
            <ExternalLink size={14} aria-hidden="true" />
            <span>{openDefaultLabel}</span>
          </button>
        ) : null}
      </div>
    </div>
  )
}
