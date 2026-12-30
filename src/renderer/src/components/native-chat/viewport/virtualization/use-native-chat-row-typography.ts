import { useCallback, useMemo, useState, type RefObject } from 'react'
import { useMeasuredWidth } from '../../../right-sidebar/layout/right-sidebar-measured-width'
import { shallow } from '@/store/shallow'
import { nativeChatColumnWidthBucket } from '../../appearance/native-chat-appearance-style'
import { useNativeChatStoreAppearanceStyle } from '../../appearance/use-native-chat-store-appearance-style'
import { DEFAULT_ROW_TYPOGRAPHY, nativeChatImagesPerRow } from './native-chat-row-height-estimate'

export function useNativeChatRowTypography(
  contentRef: RefObject<HTMLDivElement | null>,
  enabled = true
) {
  const [columnWidthPx, setColumnWidthPx] = useState<number | null>(null)
  const [imagesPerRow, setImagesPerRow] = useState(DEFAULT_ROW_TYPOGRAPHY.imagesPerRow)
  const style = useNativeChatStoreAppearanceStyle(columnWidthPx, enabled)
  const lineHeightPx = style['--chat-estimated-line-height']
  const charsPerLine = style['--chat-estimated-chars-per-line']
  const spacingScale = style['--chat-estimated-spacing-scale']
  const commitWidth = useCallback(
    (width: number | null) => {
      setColumnWidthPx(nativeChatColumnWidthBucket(width))
      if (width) {
        // Kept while equal, so a resize re-derives the transcript only where a picture row wraps.
        setImagesPerRow((current) => {
          const next = nativeChatImagesPerRow(width, spacingScale)
          return shallow(current, next) ? current : next
        })
      }
    },
    [spacingScale]
  )
  const measureWidth = useMeasuredWidth(commitWidth)
  const measureContent = useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node
      measureWidth(node)
    },
    [contentRef, measureWidth]
  )
  const typography = useMemo(
    () => ({ lineHeightPx, charsPerLine, imagesPerRow, spacingScale }),
    [lineHeightPx, charsPerLine, imagesPerRow, spacingScale]
  )
  return { measureContent, typography }
}
