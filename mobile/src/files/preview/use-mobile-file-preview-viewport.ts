import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { ScrollViewInstance } from 'react-native'
import { scrollViewElement } from '../../platform/scroll-view-element'
import { spacing } from '../../theme/mobile-theme'
import type { MobileFilePreviewBlocks } from './mobile-file-preview-blocks'
import {
  estimateMobileFilePreviewBlockHeights,
  type MobileFilePreviewBlockHeights,
  restoreMobileFilePreviewBlockOffset
} from './mobile-file-preview-viewport'

type Size = { width: number; height: number }

export function useMobileFilePreviewViewport(
  scroll: RefObject<ScrollViewInstance | null>,
  source: MobileFilePreviewBlocks,
  fontSize: number,
  rowHeight: number,
  noteHeight: number | undefined,
  reveal: boolean
) {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  const [target, setTarget] = useState<{ width: number; top: number }>()
  const width = size.width - 2 * spacing.lg
  const columns = width > 0 ? Math.max(1, Math.floor(width / (fontSize * 0.61))) : 80
  const estimates = useMemo(
    () => estimateMobileFilePreviewBlockHeights(source, columns, rowHeight),
    [source, columns, rowHeight]
  )
  const [measured, setMeasured] = useState<{
    width: number
    base: typeof estimates
    heights: typeof estimates
  }>()
  const heights =
    measured?.width === width && measured.base === estimates ? measured.heights : estimates
  const origin = spacing.lg + (noteHeight ?? 0)
  const [projection, setProjection] = useState(() => ({
    heights,
    origin,
    top: 0,
    positioned: !reveal
  }))
  const [visible, setVisible] = useState(() => ({
    first: source.targetBlock,
    start: source.targetBlock,
    end: source.targetBlock
  }))
  const applied = useRef<typeof projection>(undefined)
  const trackHeight = projection.heights.offset(projection.heights.length)
  const targetTop = target?.width === width ? target.top : undefined

  useLayoutEffect(() => {
    const node = scrollViewElement(scroll.current)
    if (!node || size.height <= 0 || width <= 0) {
      return
    }
    const liveTop = node.scrollTop
    const revealing = !projection.positioned && targetTop !== undefined && noteHeight !== undefined
    const anchorTop =
      applied.current === projection || !projection.positioned ? liveTop : projection.top
    if (projection.heights !== heights || projection.origin !== origin || revealing) {
      // Read the old track before the new extent can clamp scrollTop.
      const top = revealing
        ? heights.offset(source.targetBlock) + origin + targetTop
        : anchorTop <= projection.origin
          ? anchorTop
          : restoreMobileFilePreviewBlockOffset(
              projection.heights,
              heights,
              anchorTop - projection.origin,
              rowHeight
            ) + origin
      setProjection({ heights, origin, top, positioned: projection.positioned || revealing })
      return
    }

    if (projection.positioned) {
      if (applied.current !== projection && Math.abs(projection.top - liveTop) > 0.5) {
        node.scrollTop = projection.top
      }
      applied.current = projection
      setVisible(windowAt(projection.heights, projection.origin, node.scrollTop, size.height))
    }
  }, [
    heights,
    noteHeight,
    origin,
    projection,
    rowHeight,
    scroll,
    size.height,
    source.targetBlock,
    targetTop,
    width
  ])

  const measureBlock = useCallback(
    (index: number, blockWidth: number, height: number, columnTop?: number) => {
      if (Math.abs(blockWidth - width) > 1 || width <= 0) {
        return
      }
      if (columnTop !== undefined) {
        setTarget((current) =>
          current?.width === width && current.top === columnTop
            ? current
            : { width, top: columnTop }
        )
      }
      setMeasured((current) => {
        const previous =
          current?.width === width && current.base === estimates ? current.heights : estimates
        const updated = previous.measure(index, height)
        return updated === previous ? current : { width, base: estimates, heights: updated }
      })
    },
    [estimates, width]
  )

  return {
    visible,
    positioned: projection.positioned,
    blockWidth: width,
    trackHeight,
    heights: projection.heights,
    onLayout() {
      const node = scrollViewElement(scroll.current)
      if (node) {
        const { clientWidth, clientHeight } = node
        setSize((current) =>
          current.width === clientWidth && current.height === clientHeight
            ? current
            : { width: clientWidth, height: clientHeight }
        )
      }
    },
    onScroll(top: number) {
      if (projection.positioned) {
        const next = windowAt(projection.heights, projection.origin, top, size.height)
        setVisible((current) =>
          current.first === next.first && current.start === next.start && current.end === next.end
            ? current
            : next
        )
      }
    },
    measureBlock
  }
}

function windowAt(
  heights: MobileFilePreviewBlockHeights,
  origin: number,
  top: number,
  height: number
) {
  const localTop = top - origin
  return {
    first: heights.blockAt(localTop),
    start: heights.blockAt(localTop - height),
    end: heights.blockAt(localTop + height * 2)
  }
}
