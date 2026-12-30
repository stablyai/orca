import React, { Suspense, useRef } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectWorkspaceListAutoHidden } from '@/lib/workspace/sidebar-visibility/workspace-list-auto-hide'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { useLauncherIntro } from '../../unified-intro/launcher-intro'
import { SidebarOptionsPopover } from './SidebarOptionsPopover'
import { useWorkspaceOptionsFilterBadge } from './use-workspace-options-filter-badge'
import { WorkspaceOptionsMenuItems } from './workspace-options-menu-items'

const LazyWorktreeCardsKeptHintContent = lazy(
  () =>
    import('../../workspace-card/template/WorktreeCardsIntroNotice').then((module) => ({
      default: module.WorktreeCardsKeptHintContent
    })),
  { reloadKey: 'worktree-cards-kept-hint-content' }
)

const LazyThreadsViewHint = lazy(
  () =>
    import('../../unified-intro/ThreadsViewHint').then((module) => ({
      default: module.ThreadsViewHint
    })),
  { reloadKey: 'threads-view-hint' }
)

const dismissKeptHint = (): void => useAppStore.getState().setWorktreeCardsIntroKeptHintOpen(false)

type SidebarWorkspaceOptionsMenuProps = {
  preserveWorkspaceBoardOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
}

const SidebarWorkspaceOptionsMenu = React.memo(function SidebarWorkspaceOptionsMenu({
  preserveWorkspaceBoardOpen = false,
  onMenuOpenChange
}: SidebarWorkspaceOptionsMenuProps) {
  const t = useTranslate()
  useUiLanguageRevision()
  const badge = useWorkspaceOptionsFilterBadge()
  const { workspaceFilterCount, showClearProjectFilter } = badge
  // The thread list ignores the filters that pick workspaces.
  const threadListOnly = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && showsThreadListOnly(settings)
  )
  const activeFilterCount = badge.activeFilterCount - (threadListOnly ? workspaceFilterCount : 0)
  const hasAnyFilter = activeFilterCount > 0
  const keptHintOpen = useAppStoreKey('worktreeCardsIntroKeptHintOpen')
  const introducing = useLauncherIntro((state) => state.open)
  const unified = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalUnifiedSidebar === true
  )
  // The hint sits outside the list, so an auto-hidden list slides away on the way to it.
  const listAutoHidden = useAppStoreFields(
    ['settings', 'sidebarOpen'],
    selectWorkspaceListAutoHidden
  )
  const touring = useAppStoreKey('activeContextualTourId', (id) => id !== null)
  const underDialog = useAppStoreKey('activeModal', (modal) => modal !== 'none')
  const threadsHintOpen =
    introducing &&
    unified &&
    !threadListOnly &&
    !keptHintOpen &&
    !listAutoHidden &&
    !touring &&
    !underDialog
  const buttonRef = useRef<HTMLButtonElement>(null)

  const workspaceOptions = t(
    'auto.components.sidebar.SidebarWorkspaceOptionsMenu.9919ae1082',
    'Workspace options'
  )
  const workspaceAriaLabel = hasAnyFilter
    ? t(
        'auto.components.sidebar.SidebarWorkspaceOptionsMenu.optionsActiveFilters',
        'Workspace options ({{count}} filters active)',
        {
          count: activeFilterCount,
          defaultValue_one: 'Workspace options ({{count}} filter active)'
        }
      )
    : workspaceOptions
  const workspaceTooltip = hasAnyFilter
    ? t(
        'auto.components.sidebar.SidebarWorkspaceOptionsMenu.optionsFilterCount',
        'Workspace options ({{count}} filters)',
        {
          count: activeFilterCount,
          defaultValue_one: 'Workspace options ({{count}} filter)'
        }
      )
    : workspaceOptions
  // Named after the heading it sits on.
  const threadLabel = !threadListOnly
    ? null
    : hasAnyFilter
      ? t('threads.optionsActiveFilters', 'Thread options ({{count}} filters active)', {
          count: activeFilterCount,
          defaultValue_one: 'Thread options ({{count}} filter active)'
        })
      : t('threads.options', 'Thread options')

  return (
    <>
      <SidebarOptionsPopover
        buttonRef={buttonRef}
        ariaLabel={threadLabel ?? workspaceAriaLabel}
        tooltip={threadLabel ?? workspaceTooltip}
        preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
        onMenuOpenChange={onMenuOpenChange}
        hint={{
          open: keptHintOpen,
          onDismiss: dismissKeptHint,
          content: (
            <Suspense fallback={null}>
              <LazyWorktreeCardsKeptHintContent />
            </Suspense>
          )
        }}
      >
        <WorkspaceOptionsMenuItems
          preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
          showClearProjectFilter={showClearProjectFilter}
          workspaceFilterCount={workspaceFilterCount}
        />
      </SidebarOptionsPopover>
      {threadsHintOpen ? (
        <Suspense fallback={null}>
          <LazyThreadsViewHint anchorRef={buttonRef} />
        </Suspense>
      ) : null}
    </>
  )
})

export default SidebarWorkspaceOptionsMenu
