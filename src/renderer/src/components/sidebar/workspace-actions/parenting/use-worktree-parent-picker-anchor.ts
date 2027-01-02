import { useLayoutEffect, useMemo, useState } from 'react'
import {
  clampWorktreeParentPickerAnchorTop,
  estimateWorktreeParentPickerHeight
} from './worktree-parent-picker-placement'

type AnchorRect = Pick<DOMRect, 'height' | 'left' | 'top' | 'width'>

function getAnchorRect(anchorElement: HTMLElement | null): AnchorRect | null {
  return anchorElement?.getBoundingClientRect() ?? null
}

/** Where the picker opens: beside its row, which it follows while open; undefined without a row. */
export function useWorktreeParentPickerAnchor({
  open,
  anchorElement,
  candidateCount
}: {
  open: boolean
  anchorElement: HTMLElement | null
  candidateCount: number
}) {
  const [anchorRect, setAnchorRect] = useState<AnchorRect | null>(() =>
    getAnchorRect(anchorElement)
  )
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight)

  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const updateAnchorRect = (): void => {
      const next = getAnchorRect(anchorElement)
      setAnchorRect((prev) =>
        prev &&
        next &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height
          ? prev
          : next
      )
      setViewportHeight(window.innerHeight)
    }
    updateAnchorRect()
    window.addEventListener('resize', updateAnchorRect)
    window.addEventListener('scroll', updateAnchorRect, true)
    return () => {
      window.removeEventListener('resize', updateAnchorRect)
      window.removeEventListener('scroll', updateAnchorRect, true)
    }
  }, [anchorElement, open])

  // Transformed virtual rows offset fixed DOM anchors; pass viewport bounds through a node-free virtual anchor.
  return useMemo(() => {
    if (!anchorRect) {
      return undefined
    }
    const top = clampWorktreeParentPickerAnchorTop(
      anchorRect.top,
      estimateWorktreeParentPickerHeight(candidateCount),
      viewportHeight
    )
    const rect = new DOMRect(anchorRect.left, top, anchorRect.width, anchorRect.height)
    return { current: { getBoundingClientRect: () => rect } }
  }, [anchorRect, candidateCount, viewportHeight])
}
