import { useRef } from 'react'
import { Minimize2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { TOGGLE_TERMINAL_PANE_EXPAND_EVENT } from '@/constants/terminal'
import { ActivityTitlebarControls } from '../../components/activity/ActivityTitlebarControls'
import { useAppStore } from '../../store/index'
import { RightSidebarToggle } from './RightSidebarToggle'
import { selectActiveTerminalChromeState } from './active-terminal-chrome-selector'
import { hasCustomTitleBar } from './app-window-chrome'
import { useTopBarNotchPlan } from './use-top-bar-notch-plan'
import type { AppChromeLayout } from './use-app-chrome-layout'

export function TitlebarMainStrip({ layout }: { layout: AppChromeLayout }): React.JSX.Element {
  const t = useTranslate()
  const stripRef = useRef<HTMLDivElement | null>(null)
  const notchPlan = useTopBarNotchPlan(stripRef, true)
  const handleToggleExpand = (): void => {
    const { effectiveActiveTabId } = selectActiveTerminalChromeState(useAppStore.getState())
    if (!effectiveActiveTabId) {
      return
    }
    window.dispatchEvent(
      new CustomEvent(TOGGLE_TERMINAL_PANE_EXPAND_EVENT, {
        detail: { tabId: effectiveActiveTabId }
      })
    )
  }

  const mainContent =
    layout.activeView === 'activity' ? (
      <ActivityTitlebarControls />
    ) : layout.creationLayoutActive ? null : (
      <div
        id="titlebar-tabs"
        className={`flex flex-1 min-w-0 self-stretch${!layout.workspaceChromeActive ? ' invisible pointer-events-none' : ''}`}
      />
    )
  const rightControls = (
    <>
      {layout.showTitlebarExpandButton && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              className="titlebar-icon-button"
              onClick={handleToggleExpand}
              aria-label={t('auto.App.c1cf0b0e4a', 'Collapse pane')}
              disabled={!layout.activeTabCanExpand}
            >
              <Minimize2 size={14} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.App.c1cf0b0e4a', 'Collapse pane')}
          </TooltipContent>
        </Tooltip>
      )}
      {/* The open sidebar already renders its close button. */}
      {layout.showRightSidebarControls && !layout.rightSidebarOpen ? <RightSidebarToggle /> : null}
      {/* Reserve the custom window-controls overlay’s width. */}
      {hasCustomTitleBar && <div className="window-controls-titlebar-spacer" />}
    </>
  )

  return (
    <div ref={stripRef} className="flex flex-1 min-w-0 self-stretch items-center">
      {notchPlan.mode === 'covered' ? (
        <div
          data-notch-spacer=""
          aria-hidden
          className="shrink-0 pointer-events-none"
          style={{ width: notchPlan.gapWidth }}
        />
      ) : notchPlan.mode === 'split-left-tabs' ? (
        <>
          <div
            className="flex shrink-0 items-center self-stretch overflow-hidden"
            style={{ width: notchPlan.leftWidth }}
          >
            {mainContent}
          </div>
          <div
            data-notch-spacer=""
            aria-hidden
            className="shrink-0 pointer-events-none"
            style={{ width: notchPlan.gapWidth }}
          />
          <div className="flex flex-1 min-w-0 items-center justify-end overflow-hidden">
            {rightControls}
          </div>
        </>
      ) : (
        <>
          {notchPlan.mode === 'leading' ? (
            <div
              data-notch-spacer=""
              aria-hidden
              className="shrink-0 pointer-events-none"
              style={{ width: notchPlan.leadingWidth }}
            />
          ) : null}
          {mainContent}
          {rightControls}
          {notchPlan.mode === 'trailing' ? (
            <div
              data-notch-spacer=""
              aria-hidden
              className="shrink-0 pointer-events-none"
              style={{ width: notchPlan.trailingWidth }}
            />
          ) : null}
        </>
      )}
    </div>
  )
}
