import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  clampWorktreeParentPickerAnchorTop,
  estimateWorktreeParentPickerHeight
} from '../../workspace-actions/parenting/worktree-parent-picker-placement'

type AnchorRect = Pick<DOMRect, 'height' | 'left' | 'top' | 'width'>

function getAnchorRect(anchorElement: HTMLElement | null): AnchorRect | null {
  return anchorElement?.getBoundingClientRect() ?? null
}

export function usePinnedWorkspacePickerAnchor(args: {
  open: boolean
  anchorElement: HTMLElement | null
  candidateCount: number
  onOpenChange: (open: boolean) => void
}) {
  const { open, anchorElement, candidateCount, onOpenChange } = args
  const suppressInitialOutsideCloseRef = useRef(false)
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

  useEffect(() => {
    if (!open) {
      suppressInitialOutsideCloseRef.current = false
      return
    }
    suppressInitialOutsideCloseRef.current = true
    const timerId = window.setTimeout(() => {
      suppressInitialOutsideCloseRef.current = false
    }, 150)
    return () => window.clearTimeout(timerId)
  }, [open])

  useEffect(() => {
    if (!open || !anchorElement) {
      return
    }
    const rowList = anchorElement.closest('[data-worktree-virtual-row]')?.parentElement
    const observer = new MutationObserver(() => {
      if (!anchorElement.isConnected) {
        onOpenChange(false)
      }
    })
    observer.observe(rowList ?? anchorElement.ownerDocument.body, { childList: true })
    return () => observer.disconnect()
  }, [anchorElement, onOpenChange, open])

  // Transformed virtual rows offset fixed DOM anchors; pass viewport bounds through a node-free virtual anchor.
  const virtualAnchorRef = useMemo(() => {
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

  return { anchorRect, virtualAnchorRef, suppressInitialOutsideCloseRef }
}
