import { CollapsedSidebarHeaderSpacer } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { tabGroupBodyAnchorName } from '../tab-group/retained-pane/tab-group-body-anchor'
import { registerTabGroupBody } from '../tab-group/retained-pane/tab-group-body-geometry'

export const START_PAGE_FRAME_ID = 'start-page'

function registerBody(node: HTMLDivElement | null): (() => void) | undefined {
  return node ? registerTabGroupBody(START_PAGE_FRAME_ID, node) : undefined
}

/** The drag strip and body of the page, which has the main area to itself. */
export function StartPageFrame({
  reserveCollapsedSidebarHeaderSpace
}: {
  reserveCollapsedSidebarHeaderSpace: boolean
}): React.JSX.Element {
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  return (
    <div
      data-creation-surface=""
      className="tab-group-canvas absolute inset-0 flex flex-col overflow-hidden"
    >
      <div data-active-chat-surface="" className="flex min-h-0 flex-1 flex-col">
        <div
          data-tab-group-strip-id={START_PAGE_FRAME_ID}
          data-shell-top-strip=""
          className="flex h-(--app-header-height) shrink-0 items-stretch"
        >
          {/* Why: app regions apply in DOM order, ignoring z-index, so floating toggles stay outside the drag strip. */}
          {reserveCollapsedSidebarHeaderSpace ? <CollapsedSidebarHeaderSpacer /> : null}
          <div className="min-w-0 flex-1" data-terminal-focus-release-surface="true" />
          {rightSidebarOpen ? null : (
            <div
              data-window-controls-inset=""
              className="w-[calc(40px+var(--window-controls-width,0px))] shrink-0 [-webkit-app-region:no-drag]"
            />
          )}
        </div>
        <div
          ref={registerBody}
          className="min-h-0 flex-1"
          style={{ anchorName: tabGroupBodyAnchorName(START_PAGE_FRAME_ID) }}
        />
      </div>
    </div>
  )
}
