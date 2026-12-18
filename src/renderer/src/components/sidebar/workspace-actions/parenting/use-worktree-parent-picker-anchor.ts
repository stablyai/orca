import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { restoreFocusOnClose } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { isCommandInputCaretKey } from '@/lib/keyboard/command-input-caret-keys'
import { clampWorktreeParentPickerIndex } from './worktree-parent-picker-filtering'
import {
  clampWorktreeParentPickerAnchorTop,
  estimateWorktreeParentPickerHeight
} from './worktree-parent-picker-placement'

type AnchorRect = Pick<DOMRect, 'height' | 'left' | 'top' | 'width'>

type WorktreeParentPickerKeyboardArgs<Candidate> = {
  event: React.KeyboardEvent<HTMLInputElement>
  candidates: readonly Candidate[]
  activeIndex: number
  moveHighlight: (index: number) => void
  selectParent: (candidate: Candidate) => void
}

function getAnchorRect(anchorElement: HTMLElement | null): AnchorRect | null {
  return anchorElement?.getBoundingClientRect() ?? null
}

const FOCUSABLE_ANCHOR_SELECTOR =
  'a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])'

// Option-row anchors cannot take focus; restore it to their enclosing sidebar listbox.
export function getWorktreeParentPickerFocusRestoreTarget(
  anchorElement: HTMLElement | null
): HTMLElement | null {
  if (!anchorElement?.isConnected) {
    return null
  }
  return anchorElement.closest<HTMLElement>(FOCUSABLE_ANCHOR_SELECTOR)
}

export function handleWorktreeParentPickerKeyDown<Candidate>({
  event,
  candidates,
  activeIndex,
  moveHighlight,
  selectParent
}: WorktreeParentPickerKeyboardArgs<Candidate>): void {
  if (isImeCompositionKeyDown(event) || candidates.length === 0 || isCommandInputCaretKey(event)) {
    return
  }
  const navigate = (nextIndex: number): void => {
    event.preventDefault()
    event.stopPropagation()
    moveHighlight(clampWorktreeParentPickerIndex(nextIndex, candidates.length))
  }
  if (event.key === 'ArrowDown') {
    navigate(activeIndex + 1)
  } else if (event.key === 'ArrowUp') {
    navigate(activeIndex - 1)
  } else if (event.key === 'Home') {
    navigate(0)
  } else if (event.key === 'End') {
    navigate(candidates.length - 1)
  } else if (event.key === 'Enter') {
    const candidate = candidates[activeIndex]
    if (candidate) {
      event.preventDefault()
      event.stopPropagation()
      selectParent(candidate)
    }
  }
}

export function useWorktreeParentPickerAnchor(
  open: boolean,
  anchorElement: HTMLElement | null,
  candidateCount: number
) {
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
    // The selecting menu click can reach the just-mounted popover as an outside interaction; suppress it briefly.
    const timerId = window.setTimeout(() => {
      suppressInitialOutsideCloseRef.current = false
    }, 150)
    return () => window.clearTimeout(timerId)
  }, [open])

  // Transformed virtual rows offset fixed DOM anchors; pass viewport bounds through a node-free virtual anchor.
  const virtualAnchorRef = useMemo(() => {
    if (!anchorRect) {
      return undefined
    }
    const top = clampWorktreeParentPickerAnchorTop(
      anchorRect.top,
      // Use unfiltered candidate count so the popover does not jump while typing.
      estimateWorktreeParentPickerHeight(candidateCount),
      viewportHeight
    )
    const rect = new DOMRect(anchorRect.left, top, anchorRect.width, anchorRect.height)
    return { current: { getBoundingClientRect: () => rect } }
  }, [anchorRect, candidateCount, viewportHeight])

  return {
    virtualAnchorRef,
    // Virtual anchors have no trigger, so focus returns to the row's listbox.
    onCloseAutoFocus: (event: Event) =>
      restoreFocusOnClose(event, () =>
        getWorktreeParentPickerFocusRestoreTarget(anchorElement)?.focus()
      ),
    onInteractOutside: (event: Event) => {
      if (suppressInitialOutsideCloseRef.current) {
        event.preventDefault()
      }
    }
  }
}
