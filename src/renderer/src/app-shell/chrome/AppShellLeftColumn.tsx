import { Fragment } from 'react'
import type React from 'react'
import { cn } from '@/lib/class-names'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectWorkspaceListAutoHidden,
  selectWorkspaceListLeft
} from '@/components/app-rail/app-rail-layout'
import { LeftColumnFrame } from './LeftColumnFrame'
import type { AppChromeLayout } from './use-app-chrome-layout'

type LeftColumnLayout = Pick<
  AppChromeLayout,
  | 'appRailVisible'
  | 'appRailWidth'
  | 'showSidebar'
  | 'sidebarOpen'
  | 'listHiddenByRailPage'
  | 'leftTitlebarChromeLayout'
  | 'leftSidebarStyle'
>

/**
 * The left titlebar, the optional app rail and the workspace list.
 * Why one keyed slot with the rail on: the list (its focus, local state, and dialogs such as Workspace details with an
 * unsaved draft, plus the Workspace Board) must survive view changes, so with the rail on it always sits in the
 * column's keyed viewport. An active workspace, a rail page or the header mounting must never move it, because moving
 * it would remount it. On a rail page the viewport collapses to zero width.
 * With the rail off the DOM is exactly the plain sidebar layout (the column viewport when the header mounts, else
 * direct). A rail flag flip therefore keeps the list only while the header is mounted; with no header it remounts
 * once. That is accepted: the in-app toggle lives on Settings, where the list is not mounted, and at startup the
 * header is mounted because the list defaults open.
 * An auto-hidden list keeps its slot in the column with the rail on or off. The slot floats where the docked list sits,
 * so docking it moves nothing sideways.
 */
export function AppShellLeftColumn({
  layout,
  titlebarLeftControls,
  rail,
  list
}: {
  layout: LeftColumnLayout
  titlebarLeftControls: React.ReactNode
  rail: React.ReactNode
  list: React.ReactNode
}): React.JSX.Element {
  const railOn = layout.appRailVisible
  const startupSessionHydrated = useAppStoreKey('startupSessionHydrated')
  const { shouldMount, isFloating } = layout.leftTitlebarChromeLayout
  const listAutoHidden = useAppStoreFields(
    ['settings', 'sidebarOpen'],
    selectWorkspaceListAutoHidden
  )
  const listLeft = useAppStoreFields(
    ['settings', 'sidebarOpen', 'activeView', 'appRailPreview', 'appRailIntroStage'],
    selectWorkspaceListLeft
  )
  const listInColumn = layout.showSidebar && (railOn || shouldMount || listAutoHidden)
  const listDirect = layout.showSidebar && !listInColumn
  // The header follows the chrome layout, not the list's slot: with the rail on the list is always in the column.
  const header =
    listInColumn && shouldMount ? (
      <div
        key="titlebar-left"
        // The floating header covers the card's hairline (z-15, main.css); restore the seam and size to its own controls.
        className={
          railOn
            ? // Why: first in the DOM so Tab follows the screen (titlebar, rail, list); spans rail and list from this
              // column's live width, so drag resizes still track. Only lift above the workspace card when floating; a
              // docked header stays at auto z-index so a tinted sidebar's corner-fill shadow paints behind the card.
              `titlebar-left absolute top-0 left-0${
                isFloating
                  ? ` ${listAutoHidden ? 'z-32' : 'z-10'} titlebar-left-floating w-max border-r border-border`
                  : ' right-0'
              }`
            : `titlebar-left${
                isFloating
                  ? ' titlebar-left-floating absolute top-0 left-0 z-20 w-max border-r border-border'
                  : ''
              }`
        }
        style={
          railOn
            ? layout.sidebarOpen
              ? layout.leftSidebarStyle
              : undefined
            : {
                // Why: custom sidebar appearances are scoped to the sidebar root; mirror those vars onto the header in the same left-column panel.
                ...(layout.sidebarOpen ? layout.leftSidebarStyle : undefined),
                // Why: size from the wrapper's live width so the header tracks in-flight drag resizes (persisted to Zustand only on mouseup).
                width: layout.sidebarOpen ? '100%' : undefined
              }
        }
      >
        {titlebarLeftControls}
      </div>
    ) : null
  const column =
    railOn || listInColumn ? (
      // Remove the collapsed header from flex layout so panes reclaim the left edge.
      <LeftColumnFrame
        key="left-column"
        listAutoHidden={listAutoHidden}
        lipShown={listAutoHidden && listInColumn && !layout.listHiddenByRailPage}
        belowHeader={shouldMount}
        // Rail pages' ⌘F treats focus left here (rail, list, left titlebar) as page focus.
        data-app-left-column=""
        data-sidebar-tinted={layout.sidebarOpen && layout.leftSidebarStyle ? '' : undefined}
        className={
          railOn
            ? 'relative flex min-h-0 shrink-0 flex-row'
            : `flex min-h-0 flex-col shrink-0${layout.sidebarOpen ? '' : ' relative w-0 overflow-visible'}`
        }
      >
        {header}
        {railOn ? (
          // One stable position across views so a page switch never remounts the rail and drops keyboard focus.
          <div
            key="app-rail"
            className={cn(
              'flex min-h-0 shrink-0 flex-col',
              // The list slides out from under a docked rail; a floating rail layers itself. The header stays above both.
              listAutoHidden && layout.appRailWidth > 0 && 'relative z-31'
            )}
          >
            {/* The left titlebar covers this gap so the traffic-light row spans rail and list. */}
            {shouldMount ? <div className="h-(--app-header-height) shrink-0" /> : null}
            {rail}
          </div>
        ) : null}
        {listInColumn ? (
          // Keep a shrinkable flex viewport below the fixed header so the sidebar can scroll.
          <div
            key="worktree-list"
            // Rail-on only, so the flag-off DOM stays exactly the plain layout.
            data-left-column-list={railOn ? '' : undefined}
            className={
              listAutoHidden
                ? cn(
                    'absolute bottom-0 z-30 flex border-r border-worktree-sidebar-border bg-worktree-sidebar shadow-floating',
                    // No slide at startup, when the saved collapse replaces the default open list.
                    startupSessionHydrated &&
                      'transition-transform duration-[420ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
                    // The tint fill for the card's corners would show as a strip beside the floating list.
                    '[&_[data-sidebar-content-shell]]:shadow-none!',
                    shouldMount ? 'top-(--app-header-height)' : 'top-0',
                    layout.listHiddenByRailPage && 'invisible'
                  )
                : railOn
                  ? `flex min-h-0 shrink-0${
                      layout.sidebarOpen
                        ? ' mt-(--app-header-height)'
                        : layout.listHiddenByRailPage
                          ? ' w-0 overflow-hidden'
                          : ' w-0'
                    }`
                  : // The list fills the column, which grows past the saved width when the header needs more room.
                    'flex min-h-0 flex-1 *:grow'
            }
            // As on the floating rail: docked DevTools, a native view, swaps to a snapshot under the list.
            data-paints-over-native-views={listAutoHidden ? '' : undefined}
            data-floating-workspace-list={listAutoHidden ? '' : undefined}
            style={
              listAutoHidden
                ? {
                    ...layout.leftSidebarStyle,
                    left: layout.appRailWidth,
                    paddingLeft: listLeft - layout.appRailWidth
                  }
                : undefined
            }
          >
            {list}
          </div>
        ) : null}
      </LeftColumnFrame>
    ) : null
  return (
    <>
      {column}
      {listDirect ? <Fragment key="worktree-list-direct">{list}</Fragment> : null}
    </>
  )
}
