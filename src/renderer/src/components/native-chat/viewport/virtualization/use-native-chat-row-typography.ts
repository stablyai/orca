import { useCallback, useMemo, useState, type RefObject } from 'react'
import { useMeasuredWidth } from '../../../right-sidebar/layout/right-sidebar-measured-width'
import { nativeChatColumnWidthBucket } from '../../appearance/native-chat-appearance-style'
import { useNativeChatStoreAppearanceStyle } from '../../appearance/use-native-chat-store-appearance-style'
import { useMediaQuery } from '@/hooks/use-media-query'

export function useNativeChatRowTypography(
  contentRef: RefObject<HTMLDivElement | null>,
  enabled = true
) {
  const [columnWidthPx, setColumnWidthPx] = useState<number | null>(null)
  const commitWidth = useCallback((width: number | null) => {
    setColumnWidthPx(nativeChatColumnWidthBucket(width))
  }, [])
  const measureWidth = useMeasuredWidth(commitWidth)
  const measureContent = useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node
      measureWidth(node)
    },
    [contentRef, measureWidth]
  )
  const style = useNativeChatStoreAppearanceStyle(columnWidthPx, enabled)
  const lineHeightPx = style['--chat-estimated-line-height']
  const charsPerLine = style['--chat-estimated-chars-per-line']
  const spacingScale = style['--chat-estimated-spacing-scale']
  // The `can-hover` variant's query: earlier replies reveal their actions where it matches.
  const noHover = !useMediaQuery('(hover: hover)')
  const typography = useMemo(
    () => ({ lineHeightPx, charsPerLine, spacingScale, noHover }),
    [lineHeightPx, charsPerLine, spacingScale, noHover]
  )
  return { measureContent, typography }
}
