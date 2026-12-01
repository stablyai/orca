import { useEffect, useState } from 'react'
import { runAfterInteractions } from '../../platform/after-interactions'
import { MOBILE_FILE_HIGHLIGHT_CHARS } from '../session-documents/mobile-file-syntax'
import { highlightMobileFilePreview } from './mobile-file-preview-syntax'

export function useMobileFilePreviewSyntax(
  text: string,
  language: string,
  firstVisibleOffset: number,
  selecting = false
) {
  const [syntax, setSyntax] = useState<ReturnType<typeof highlightMobileFilePreview>>()
  const canHighlight = firstVisibleOffset < MOBILE_FILE_HIGHLIGHT_CHARS && language !== 'plaintext'

  useEffect(() => {
    if (!canHighlight || selecting || syntax) {
      return
    }

    let cancelled = false
    let idle: ReturnType<typeof runAfterInteractions> | undefined
    const frame = requestAnimationFrame(() => {
      idle = runAfterInteractions(() => {
        if (!cancelled) {
          setSyntax(highlightMobileFilePreview(text, language))
        }
      })
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      idle?.cancel()
    }
  }, [canHighlight, language, selecting, syntax, text])

  return syntax
}
