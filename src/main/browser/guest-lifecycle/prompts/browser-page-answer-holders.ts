// Which of this process's own page prompts, pickers, prints and download copies an answer names.
import { holdsBrowserDownloadCopy } from '../manager/downloads/browser-download-copy-offers'
import { holdsBrowserFileChooser } from './browser-file-chooser-viewers'
import { holdsBrowserPagePrompt } from './browser-page-prompts'
import { holdsBrowserPrintPdf } from './browser-print-viewers'

const HOLDERS: Readonly<Record<string, (id: string) => boolean>> = {
  'browser.pagePromptAnswer': holdsBrowserPagePrompt,
  'browser.fileChooserAnswer': holdsBrowserFileChooser,
  'browser.readPrintPdf': holdsBrowserPrintPdf,
  'browser.releasePrintPdf': holdsBrowserPrintPdf,
  'browser.downloadCopyStream': holdsBrowserDownloadCopy,
  'browser.releaseDownloadCopy': holdsBrowserDownloadCopy
}

/** Whether this process raised what a page-less answer names; false for any other method. */
export function holdsBrowserPageAnswer(method: string, id: string): boolean {
  return Object.hasOwn(HOLDERS, method) && HOLDERS[method]!(id)
}
