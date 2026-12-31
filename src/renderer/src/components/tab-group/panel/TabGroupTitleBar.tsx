import { CollapsedSidebarHeaderSpacer } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** The empty bar above wrapped tab rows: it drags the window and leaves room for the window's own controls. */
export function TabGroupTitleBar(): React.JSX.Element {
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const sidebarOpen = useAppStoreKey('sidebarOpen')
  return (
    <div
      data-tab-group-title-bar=""
      className="flex h-(--app-header-height) shrink-0 items-stretch border-b border-sidebar-border"
    >
      {/* Why spacers: app regions apply in DOM order, so a drag area under the floating controls would take their clicks. */}
      {sidebarOpen ? null : <CollapsedSidebarHeaderSpacer />}
      <div className="min-w-0 flex-1" data-terminal-focus-release-surface="true" />
      {rightSidebarOpen ? null : (
        <div
          data-window-controls-inset=""
          className="w-[calc(40px+var(--window-controls-width,0px))] shrink-0 [-webkit-app-region:no-drag]"
        />
      )}
    </div>
  )
}
