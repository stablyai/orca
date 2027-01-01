import { useLayoutEffect } from 'react'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { observeSidebarLiveWidth } from './sidebar-live-width'

export const WORKSPACE_SIDEBAR_MIN_WIDTH = 220
export const WORKSPACE_SIDEBAR_MAX_WIDTH = 500

// Preserve the saved width when the titlebar keeps the drawn sidebar wider.
export function resolveWorkspaceSidebarFinalWidth(
  draft: number,
  start: number,
  saved: number
): number {
  return draft < start ? Math.min(draft, saved) : draft
}

// Why the drawn width: the docked left column can render the list wider than its saved width (a wider titlebar).
export function useWorkspaceSidebarResize(
  isOpen: boolean
): ReturnType<typeof useSidebarResize<HTMLDivElement>> {
  const sidebarWidth = useAppStoreKey('sidebarWidth')
  const resize = useSidebarResize<HTMLDivElement>({
    isOpen,
    width: sidebarWidth,
    minWidth: WORKSPACE_SIDEBAR_MIN_WIDTH,
    maxWidth: WORKSPACE_SIDEBAR_MAX_WIDTH,
    deltaSign: 1,
    setWidth: appStoreActions.setSidebarWidth,
    measureStartSize: (shell) => Math.round(shell.getBoundingClientRect().width),
    // A left drag from a titlebar-widened edge moves nothing on screen, so it must not raise the saved width.
    resolveFinalWidth: (draft, start) =>
      resolveWorkspaceSidebarFinalWidth(draft, start, sidebarWidth)
  })
  const { containerRef } = resize
  useLayoutEffect(
    () => (containerRef.current ? observeSidebarLiveWidth(containerRef.current) : undefined),
    [containerRef]
  )
  return resize
}
