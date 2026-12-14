import { useSidebarResize } from '@/hooks/useSidebarResize'
import { setSidebarLiveWidth } from './chrome/sidebar-live-width'
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH } from './sidebar-layout-constants'

/** Column resize that never keeps the saved width while the sidebar is docked on top. */
export function useSidebarColumnResize(args: {
  isOpen: boolean
  width: number
  setWidth: (width: number) => void
  topDocked: boolean
}) {
  return useSidebarResize<HTMLDivElement>({
    isOpen: args.isOpen,
    width: args.width,
    minWidth: SIDEBAR_MIN_WIDTH,
    maxWidth: SIDEBAR_MAX_WIDTH,
    deltaSign: 1,
    setWidth: args.setWidth,
    onDraftWidthChange: setSidebarLiveWidth,
    applyRenderedSize: args.topDocked
      ? (container) => {
          container.style.width = '100%'
        }
      : undefined
  })
}
