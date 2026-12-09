import { Suspense } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { TerminalController } from './use-terminal-controller'

const BrowserPane = lazy(() => import('../../browser-pane/assemble-chrome/browser-workspace-pane'))

export function TerminalLegacyBrowserPanes({
  controller
}: {
  controller: TerminalController
}): React.JSX.Element {
  const { activeBrowserTabId, activeTabType, activeView, shownWorktreeIds, workspaceSurfaces } =
    controller
  const shownBrowserTabs = useAppStoreFields(
    ['browserTabsByWorktree'],
    useShallow((state) =>
      Object.fromEntries(
        Array.from(shownWorktreeIds, (id) => [id, state.browserTabsByWorktree[id]] as const)
      )
    )
  )
  return (
    <div
      className={`relative flex-1 min-h-0 overflow-hidden ${
        activeTabType !== 'browser' ? 'hidden' : ''
      }`}
    >
      {workspaceSurfaces.map((workspace) => {
        const isVisibleWorktree = activeView === 'terminal' && shownWorktreeIds.has(workspace.id)
        const browserTabs = isVisibleWorktree ? (shownBrowserTabs[workspace.id] ?? []) : []
        if (browserTabs.length === 0) {
          return null
        }
        return (
          <div
            key={`browser-${workspace.id}`}
            className={isVisibleWorktree ? 'absolute inset-0' : 'absolute inset-0 hidden'}
            aria-hidden={!isVisibleWorktree}
          >
            {browserTabs.map((browserTab) => {
              const isBrowserActive =
                isVisibleWorktree &&
                activeTabType === 'browser' &&
                browserTab.id === activeBrowserTabId
              return (
                <div
                  key={browserTab.id}
                  className={`absolute inset-0${
                    isBrowserActive ? '' : ' pointer-events-none hidden'
                  }`}
                >
                  {isBrowserActive ? (
                    <Suspense fallback={null}>
                      <BrowserPane browserTab={browserTab} isActive={isBrowserActive} />
                    </Suspense>
                  ) : null}
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
