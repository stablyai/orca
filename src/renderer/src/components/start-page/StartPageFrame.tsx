import { CollapsedSidebarHeaderSpacer } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { tabGroupBodyAnchorName } from '../tab-group/retained-pane/tab-group-body-anchor'
import { registerTabGroupBody } from '../tab-group/retained-pane/tab-group-body-geometry'
import { StartPageTabSlot } from './StartPageTabSlot'

export const START_PAGE_FRAME_ID = 'start-page'

function registerBody(node: HTMLDivElement | null): (() => void) | undefined {
  return node ? registerTabGroupBody(START_PAGE_FRAME_ID, node) : undefined
}

/** The strip and body of a page with no tab group under it: no workspace yet, or one being made. */
export function StartPageFrame({
  reserveCollapsedSidebarHeaderSpace
}: {
  reserveCollapsedSidebarHeaderSpace: boolean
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
          className="flex h-(--app-header-height) shrink-0 items-stretch border-b border-sidebar-border"
        >
          {reserveCollapsedSidebarHeaderSpace ? <CollapsedSidebarHeaderSpacer /> : null}
          <div className="flex shrink-0 items-center px-tab-strip-inset">
            <StartPageTabSlot />
          </div>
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
