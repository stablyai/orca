import { useEffect, useSyncExternalStore } from 'react'
import {
  cancelTabSpotEnd,
  endTabSpotSoon,
  followTabSpot,
  readShownTabSpot,
  subscribeShownTabSpot
} from '@/components/tab-group/drag/tab-spot-tracker'
import {
  isWorkspaceShown,
  keepHeldWorkspace
} from '@/components/tab-group/drag/workspace-hold-preview'
import type { HoveredTabSpot } from '@/components/tab-group/drag/tab-workspace-spot'
import { cn } from '@/lib/class-names'

const LOOK: Record<HoveredTabSpot['kind'], string> = {
  row: 'rounded-lg bg-worktree-sidebar-accent/40 ring-1 ring-inset ring-worktree-sidebar-ring',
  insertion: 'bg-chart-2',
  area: 'tab-drop-overlay'
}

export function useShownTabSpot(): HoveredTabSpot | null {
  return useSyncExternalStore(subscribeShownTabSpot, readShownTabSpot)
}

/** Answers for a tab dragged here from another window. */
function answerOtherWindows(): (() => void) | undefined {
  const ownership = window.api?.ownership
  return ownership?.onTabSpotAsked?.((question) => {
    if (!question) {
      endTabSpotSoon()
      return
    }
    cancelTabSpotEnd()
    const { seq, x, y, from, dropping } = question
    const spot = followTabSpot(x, y, from)?.spot ?? null
    if (dropping && spot && isWorkspaceShown(spot)) {
      keepHeldWorkspace()
    }
    ownership.answerTabSpot?.(seq, spot)
  })
}

/** Outlines the place in another workspace where the dragged tab would land. */
export function TabSpotHighlight(): React.JSX.Element | null {
  const hovered = useShownTabSpot()
  useEffect(answerOtherWindows, [])
  if (!hovered) {
    return null
  }
  const { kind, rect, spot } = hovered
  return (
    <div
      aria-hidden="true"
      data-tab-workspace-spot={spot ? kind : 'refused'}
      className={cn(
        'pointer-events-none',
        spot ? LOOK[kind] : 'rounded-lg bg-background/60 ring-1 ring-inset ring-border'
      )}
      style={{ position: 'fixed', zIndex: 10001, ...rect }}
    />
  )
}
