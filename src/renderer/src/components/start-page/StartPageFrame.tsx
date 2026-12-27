import { CollapsedSidebarHeaderSpacer } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { cn } from '@/lib/class-names'
import { tabGroupBodyAnchorName } from '../tab-group/retained-pane/tab-group-body-anchor'
import { registerTabGroupBody } from '../tab-group/retained-pane/tab-group-body-geometry'
import { StartPageTabSlot } from '../tab-group/panel/StartPageTabSlot'

export const START_PAGE_FRAME_ID = 'start-page'

function registerBody(node: HTMLDivElement | null): (() => void) | undefined {
  return node ? registerTabGroupBody(START_PAGE_FRAME_ID, node) : undefined
}

/** The strip and body of a page with the main area to itself: a full page, no workspace yet, or one being made. */
export function StartPageFrame({
  reserveCollapsedSidebarHeaderSpace,
  hasTab
}: {
  reserveCollapsedSidebarHeaderSpace: boolean
  hasTab: boolean
}): React.JSX.Element {
  return (
    <div
      data-creation-surface=""
      className="tab-group-canvas absolute inset-0 flex flex-col overflow-hidden"
    >
      <div data-active-chat-surface="" className="flex min-h-0 flex-1 flex-col">
        <div
          data-tab-group-strip-id={START_PAGE_FRAME_ID}
          data-shell-top-strip=""
          className={cn(
            'flex h-(--app-header-height) shrink-0 items-stretch',
            hasTab ? 'border-b border-sidebar-border' : '[-webkit-app-region:drag]'
          )}
        >
          {reserveCollapsedSidebarHeaderSpace ? <CollapsedSidebarHeaderSpacer /> : null}
          {hasTab ? (
            <div className="flex shrink-0 items-center px-tab-strip-inset">
              <StartPageTabSlot />
            </div>
          ) : null}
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
