import { useMemo } from 'react'
import {
  advanceAcrossBrowserPageConversion,
  returnAcrossBrowserPageConversion
} from '@/lib/browser/history/browser-page-conversion-history'
import type { DocPreviewHistory } from './doc-preview-webview-history'
import type { HtmlDocPreviewProps } from './html-doc-preview-props'

/** Guest replacement loses history; exhausted history crosses the document/browser conversion in both directions. */
export function useDocPreviewConversionHistory({
  previewId,
  history,
  convertedFrom,
  convertedTo
}: Pick<HtmlDocPreviewProps, 'previewId' | 'convertedFrom' | 'convertedTo'> & {
  history: DocPreviewHistory
}): DocPreviewHistory {
  return useMemo(
    () =>
      convertedFrom || convertedTo
        ? {
            ...history,
            canGoBack: history.canGoBack || Boolean(convertedFrom),
            canGoForward: history.canGoForward || Boolean(convertedTo),
            goBack: (): void => {
              if (history.canGoBack) {
                history.goBack()
                return
              }
              if (convertedFrom) {
                returnAcrossBrowserPageConversion(previewId, convertedFrom)
              }
            },
            goForward: (): void => {
              if (history.canGoForward) {
                history.goForward()
                return
              }
              if (convertedTo) {
                advanceAcrossBrowserPageConversion(previewId, convertedTo)
              }
            }
          }
        : history,
    [convertedFrom, convertedTo, history, previewId]
  )
}
