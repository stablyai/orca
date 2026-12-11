import React, { useCallback, useId, useRef, useState } from 'react'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { isEventTargetInsideCurrentTarget } from '../../workspace-card/controller/worktree-card-dom-events'
import WorktreeContextMenuView from './WorktreeContextMenuView'
import type {
  WorktreeContextMenuOpenRequest,
  WorktreeContextMenuProps
} from './worktree-context-menu-types'
import {
  WORKTREE_CONTEXT_MENU_SCOPE_ATTR,
  WorktreeContextMenuPortalScope,
  isFromWorkspaceAgentRow,
  isOwnedWorktreeContextMenuPortal,
  shouldIgnoreNestedWorktreeContextMenuScope,
  shouldSuppressContextMenuFollowUpClick,
  shouldUseNativeContextMenu
} from './worktree-context-menu-policy'

// Mount the heavy 25-subscription menu controller only after right-click, then unmount via onLifecycleComplete.
const WorktreeContextMenu = React.memo(function WorktreeContextMenu(
  props: WorktreeContextMenuProps
) {
  const { children, onContextMenuSelect, onLifecycleComplete, selectedWorktrees, worktree } = props
  const portalScope = useId()
  const scopeRef = useRef<HTMLDivElement>(null)
  const contextMenuOpenedAtRef = useRef<number | null>(null)
  const openNonceRef = useRef(0)
  const [openRequest, setOpenRequest] = useState<WorktreeContextMenuOpenRequest | null>(null)

  const openContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>, fromPortal = false): void => {
      event.preventDefault()
      contextMenuOpenedAtRef.current = Date.now()
      window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
      const bounds = event.currentTarget.getBoundingClientRect()
      openNonceRef.current += 1
      setOpenRequest({
        nonce: openNonceRef.current,
        point: { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
        developerMenuRevealed: event.altKey,
        openedFromAgentRow:
          fromPortal || isFromWorkspaceAgentRow(event.currentTarget, event.target),
        contextWorktrees: fromPortal
          ? [worktree]
          : (onContextMenuSelect?.(event) ?? selectedWorktrees ?? [worktree])
      })
    },
    [onContextMenuSelect, selectedWorktrees, worktree]
  )

  const handleLifecycleComplete = useCallback(() => {
    setOpenRequest(null)
    onLifecycleComplete?.()
  }, [onLifecycleComplete])

  const handleClickCapture = useCallback((event: React.SyntheticEvent) => {
    const openedAt = contextMenuOpenedAtRef.current
    if (openedAt == null || !shouldSuppressContextMenuFollowUpClick(openedAt, Date.now())) {
      if (openedAt != null) {
        contextMenuOpenedAtRef.current = null
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    contextMenuOpenedAtRef.current = null
  }, [])

  return (
    <div
      ref={scopeRef}
      className="relative"
      {...{ [WORKTREE_CONTEXT_MENU_SCOPE_ATTR]: 'worktree' }}
      onContextMenuCapture={(event) => {
        if (
          !isEventTargetInsideCurrentTarget(event.currentTarget, event.target) ||
          shouldUseNativeContextMenu(event.target) ||
          shouldIgnoreNestedWorktreeContextMenuScope(event.currentTarget, event.target)
        ) {
          return
        }
        openContextMenu(event)
      }}
      onContextMenu={(event) => {
        // Portaled rows let the hover's selected-text Copy handler capture first.
        if (
          !event.defaultPrevented &&
          isOwnedWorktreeContextMenuPortal(event.target, portalScope)
        ) {
          event.stopPropagation()
          openContextMenu(event, true)
        }
      }}
      onClickCapture={handleClickCapture}
    >
      <WorktreeContextMenuPortalScope.Provider value={portalScope}>
        {children}
      </WorktreeContextMenuPortalScope.Provider>
      {openRequest ? (
        <WorktreeContextMenuView
          {...props}
          openRequest={openRequest}
          externalScopeRef={scopeRef}
          externalOpenedAtRef={contextMenuOpenedAtRef}
          onLifecycleComplete={handleLifecycleComplete}
        />
      ) : null}
    </div>
  )
})

export default WorktreeContextMenu
import './worktree-context-menu-policy'
