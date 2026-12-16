import React, { Suspense, useRef } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { VirtualizedWorktreeViewportProps } from './viewport-props'
import { useWorktreeViewportKeyboardNavigation } from './use-keyboard-navigation'
import { useWorktreeSidebarScrollSuppression } from './use-scroll-suppression'

const Viewport = lazyWithPreload(
  () =>
    import('./VirtualizedWorktreeViewport').then((module) => ({
      default: module.VirtualizedWorktreeViewport
    })),
  { reloadKey: 'worktree-viewport' }
)

export const preloadWorktreeViewport = Viewport.preload

// Keep keyboard navigation live from the first row, even while its cards load.
export const WorktreeViewport = React.memo(function WorktreeViewport(
  props: VirtualizedWorktreeViewportProps
) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrollSuppression = useWorktreeSidebarScrollSuppression(scrollRef)
  const keyboardNav = useWorktreeViewportKeyboardNavigation({
    props,
    scrollRef,
    markDirectScrollInput: scrollSuppression.markDirectScrollInput
  })

  return (
    <Suspense fallback={<div className="relative min-h-0 flex-1" />}>
      <Viewport
        viewport={props}
        scrollRef={scrollRef}
        scrollSuppression={scrollSuppression}
        keyboardNav={keyboardNav}
      />
    </Suspense>
  )
})
