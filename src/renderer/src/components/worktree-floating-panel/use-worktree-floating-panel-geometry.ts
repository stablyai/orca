import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  anchorFloatingTerminalPanelBounds,
  clampFloatingTerminalBounds,
  getDefaultFloatingTerminalCommittedBounds,
  hasUsableFloatingTerminalPanelViewport,
  resolveFloatingTerminalPanelCommittedBounds,
  type FloatingTerminalAnchoredPanelBounds,
  type FloatingTerminalPanelBounds,
  type FloatingTerminalPanelCommittedBounds
} from '../floating-terminal/geometry/floating-terminal-panel-bounds'
import {
  persistWorktreeFloatingPanelViewState,
  readWorktreeFloatingPanelViewStates
} from './worktree-floating-panel-view-state'

// Why: both floating panels open at once must not stack exactly on top of each other.
const OFFSET_FROM_FLOATING_WORKSPACE_PX = 32
// Why: commands an agent suggests get run here, so the chat must stay readable beside the panel.
const DEFAULT_WIDTH_PX = 640
const DEFAULT_HEIGHT_PX = 380

export function defaultWorktreeFloatingPanelBounds(): FloatingTerminalAnchoredPanelBounds {
  const floatingWorkspaceDefault = getDefaultFloatingTerminalCommittedBounds()
  return {
    ...floatingWorkspaceDefault,
    width: DEFAULT_WIDTH_PX,
    height: DEFAULT_HEIGHT_PX,
    offsetX: floatingWorkspaceDefault.offsetX + OFFSET_FROM_FLOATING_WORKSPACE_PX,
    offsetY: floatingWorkspaceDefault.offsetY + OFFSET_FROM_FLOATING_WORKSPACE_PX
  }
}

function renderedBounds(
  committed: FloatingTerminalPanelCommittedBounds
): FloatingTerminalPanelBounds {
  return clampFloatingTerminalBounds(resolveFloatingTerminalPanelCommittedBounds(committed))
}

/** Window-relative bounds of one workspace's floating panel, restored and saved per client. */
export function useWorktreeFloatingPanelGeometry(worktreeId: string) {
  const [initial] = useState(() => readWorktreeFloatingPanelViewStates()[worktreeId])
  const committedBoundsRef = useRef(initial?.bounds ?? defaultWorktreeFloatingPanelBounds())
  const [bounds, setBounds] = useState(() =>
    renderedBounds(initial?.bounds ?? defaultWorktreeFloatingPanelBounds())
  )
  const stagedBoundsRef = useRef<FloatingTerminalPanelBounds | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    bounds: FloatingTerminalPanelBounds
    moved: boolean
  } | null>(null)

  const reconcileBounds = useCallback((): void => {
    // A minimized or collapsed window reports no usable viewport; keep the last bounds.
    if (!hasUsableFloatingTerminalPanelViewport()) {
      return
    }
    setBounds(renderedBounds(committedBoundsRef.current))
  }, [])

  useLayoutEffect(() => {
    reconcileBounds()
  }, [reconcileBounds])

  useEffect(() => {
    window.addEventListener('resize', reconcileBounds)
    return () => window.removeEventListener('resize', reconcileBounds)
  }, [reconcileBounds])

  const previewUserBounds = useCallback((nextBounds: FloatingTerminalPanelBounds): void => {
    const clampedBounds = clampFloatingTerminalBounds(nextBounds)
    stagedBoundsRef.current = clampedBounds
    setBounds(clampedBounds)
  }, [])

  const commitUserBounds = useCallback(
    (nextBounds?: FloatingTerminalPanelBounds | null): void => {
      const target = nextBounds === undefined ? stagedBoundsRef.current : nextBounds
      if (!target) {
        return
      }
      const clampedBounds = clampFloatingTerminalBounds(target)
      stagedBoundsRef.current = null
      setBounds(clampedBounds)
      const anchoredBounds = anchorFloatingTerminalPanelBounds(clampedBounds)
      if (!anchoredBounds) {
        return
      }
      committedBoundsRef.current = anchoredBounds
      persistWorktreeFloatingPanelViewState(worktreeId, { bounds: anchoredBounds })
    },
    [worktreeId]
  )

  return { bounds, dragRef, previewUserBounds, commitUserBounds }
}
