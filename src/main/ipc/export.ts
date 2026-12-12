import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { writeFile } from 'node:fs/promises'
import { ExportTimeoutError, htmlToPdf } from '../lib/html-to-pdf'
import { replaceLocalFileBytesIfUnchanged } from '../filesystem/local-file-io/local-disk-bytes-replace'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import {
  pdfExportFailure,
  type PdfExportResult
} from '../../shared/document-preview/pdf-export-failure-copy'

export type ExportHtmlToPdfArgs = {
  html: string
  title: string
}

export type ExportHtmlToPdfResult = PdfExportResult

export function registerExportHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('export:html-to-pdf')
  }
  ipc.handle(
    'export:html-to-pdf',
    async (event, args: ExportHtmlToPdfArgs): Promise<ExportHtmlToPdfResult> => {
      const { html, title } = args
      if (!html.trim()) {
        return pdfExportFailure('noContent')
      }

      const lifetime = abortWhenRendererGone(event.sender)
      try {
        const pdfBuffer = await htmlToPdf(html, lifetime.signal)
        lifetime.signal.throwIfAborted()

        // Keep long titles and Windows-forbidden characters out of suggested save filenames.
        const sanitizedTitle =
          sliceAtCodeUnitLimit(title.replace(/[/\\:*?"<>|]/g, '_'), 100) || 'export'
        const defaultFilename = `${sanitizedTitle}.pdf`

        const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined
        const dialogOptions = {
          defaultPath: defaultFilename,
          filters: [{ name: 'PDF', extensions: ['pdf'] }]
        }
        const { canceled, filePath } = parent
          ? await dialog.showSaveDialog(parent, dialogOptions)
          : await dialog.showSaveDialog(dialogOptions)

        lifetime.signal.throwIfAborted()
        if (canceled || !filePath) {
          return { success: false, cancelled: true }
        }

        lifetime.dispose()
        const written = await replaceLocalFileBytesIfUnchanged(
          filePath,
          (tempPath) => writeFile(tempPath, pdfBuffer, { flag: 'wx', mode: 0o600 }),
          {}
        )
        if (!written.ok) {
          return {
            success: false,
            error: 'The destination has too many symbolic links to resolve.'
          }
        }
        return { success: true, filePath }
      } catch (error) {
        if (lifetime.signal.aborted) {
          return { success: false, cancelled: true }
        }
        if (error instanceof ExportTimeoutError) {
          return pdfExportFailure('timedOut')
        }
        return error instanceof Error
          ? { success: false, error: error.message }
          : pdfExportFailure('failed')
      } finally {
        lifetime.dispose()
      }
    }
  )
}
