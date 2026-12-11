import React, { useEffect, useRef } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useWorktreeContextMenuModel } from './use-worktree-context-menu-model'
import type { WorktreeContextMenuActiveProps } from './worktree-context-menu-types'

const LazyWorktreeContextMenuPopup = lazyWithRetry(
  () =>
    import('./WorktreeContextMenuPopup').then((module) => ({
      default: module.WorktreeContextMenuPopup
    })),
  { reloadKey: 'worktree-context-menu-popup' }
)

export default function WorktreeContextMenuView(props: WorktreeContextMenuActiveProps) {
  const { openRequest, onOpenChange } = props
  const model = useWorktreeContextMenuModel(props)
  const { setContextWorktrees, setDeveloperMenuRevealed, setMenuOpenState, setMenuPoint } = model
  const lastHandledNonceRef = useRef<number | null>(null)
  useEffect(() => {
    if (lastHandledNonceRef.current === openRequest.nonce) {
      return
    }
    const isInitialMount = lastHandledNonceRef.current === null
    lastHandledNonceRef.current = openRequest.nonce
    if (isInitialMount) {
      onOpenChange?.(true)
      return
    }
    setDeveloperMenuRevealed(openRequest.developerMenuRevealed)
    setContextWorktrees(openRequest.contextWorktrees)
    setMenuPoint(openRequest.point)
    setMenuOpenState(true)
  }, [
    onOpenChange,
    openRequest,
    setContextWorktrees,
    setDeveloperMenuRevealed,
    setMenuOpenState,
    setMenuPoint
  ])
  return (
    <React.Suspense fallback={null}>
      <LazyWorktreeContextMenuPopup
        model={model}
        openedFromAgentRow={openRequest.openedFromAgentRow}
      />
    </React.Suspense>
  )
}
