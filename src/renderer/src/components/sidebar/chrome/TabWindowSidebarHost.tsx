import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore
} from 'react'
import { Archive, FolderX, Terminal } from 'lucide-react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import {
  readBotHostListed,
  readBotHostListFailed,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { useBotGroups } from '@/lib/bot-group-list'
import { useBotHostDown } from '@/lib/bot-host-views'
import {
  resolveTabWindowSidebarScope,
  type RememberedTabWindowSource,
  type TabWindowSidebarScope
} from '@/lib/workspace/ownership/tab-window-sidebar-scope'
import {
  currentWindowWorkspaceRef,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  resolveWorkspaceAgent,
  workspaceMayHaveAgent
} from '../../../../../shared/bots/work/workspace-agent-resolution'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import { createHostScopedRepoOf } from '../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { SidebarLoadingStatus } from '../SidebarLoadingStatus'
import { ScopedWindowSidebarList } from './ScopedWindowSidebarList'
import { SidebarBotShortcuts } from '../SidebarBotSections'
import { readWorktreeListShortcut } from '../worktree-list/navigation/use-keyboard'
import { watchSidebarInput } from '../worktree-list/navigation/watch-pending-sidebar-rename'

const SidebarBotsSection = lazyWithPreload(() =>
  import('@/components/bots/sidebar/SidebarBotsSection').then((module) => ({
    default: module.SidebarBotsSection
  }))
)

const EMPTY_PROJECT_GROUPS: readonly ProjectGroup[] = []

function TabWindowFallbackSidebar({
  scope
}: {
  scope: Extract<TabWindowSidebarScope, { kind: 'floating' | 'unavailable' }>
}): React.JSX.Element {
  const t = useTranslate()
  const isFloating = scope.kind === 'floating'
  const title = isFloating
    ? t('auto.components.activity.standaloneWorktree.floatingTerminal', 'Floating terminal')
    : (scope.label ??
      (scope.reason === 'bot-deleted' || scope.reason === 'bot-unavailable'
        ? t('sidebar.tabWindow.deletedBotFallback', 'Bot')
        : t('sidebar.tabWindow.unavailableWorkspaceFallback', 'Workspace')))
  const subtitle = isFloating
    ? null
    : scope.reason === 'workspace-archived'
      ? t('sidebar.tabWindow.workspaceArchived', 'Archived')
      : scope.reason === 'bot-deleted'
        ? t('sidebar.tabWindow.botRemoved', 'Bot deleted')
        : scope.reason === 'bot-unavailable'
          ? t('sidebar.tabWindow.botUnavailable', 'Unable to load bot')
          : t('sidebar.tabWindow.workspaceRemoved', 'Source workspace removed')
  const icon = isFloating ? (
    <Terminal className="size-4" aria-hidden />
  ) : scope.reason === 'workspace-archived' ? (
    <Archive className="size-4" aria-hidden />
  ) : scope.reason === 'bot-deleted' || scope.reason === 'bot-unavailable' ? (
    <BotFaceIcon className="size-4" aria-hidden />
  ) : (
    <FolderX className="size-4" aria-hidden />
  )

  return (
    <div
      data-scoped-window-sidebar=""
      data-tab-window-fallback={isFloating ? 'floating' : scope.reason}
      className="flex min-h-0 flex-1 flex-col pt-1 px-1"
    >
      <div
        role="status"
        className="flex items-center gap-2 rounded-md px-2 py-2 text-muted-foreground"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-worktree-sidebar-foreground/6 text-muted-foreground">
          {icon}
        </span>
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <span className="truncate text-[13px] leading-5 font-medium text-foreground/80">
            {title}
          </span>
          {subtitle ? (
            <span className="truncate text-2xs leading-4 text-muted-foreground">{subtitle}</span>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/** Dispatches popped-out tab, workspace, and project sidebars without mounting tab hooks in non-tab windows. */
export function ScopedWindowSidebarHost(
  props: { isTab: boolean; onOpenBot: () => void; shortcutsOnly?: boolean } & React.ComponentProps<
    typeof ScopedWindowSidebarList
  >
): React.JSX.Element | null {
  return props.isTab ? <TabWindowSidebarHost {...props} /> : <ScopedWindowSidebarList {...props} />
}

/** Routes a popped-out tab window's sidebar to its source bot, workspace, floating terminal, or unavailable fallback. */
export function TabWindowSidebarHost({
  onOpenBot,
  shortcutsOnly = false,
  ...listProps
}: {
  onOpenBot: () => void
  shortcutsOnly?: boolean
} & Omit<
  React.ComponentProps<typeof ScopedWindowSidebarList>,
  'projectRepoId'
>): React.JSX.Element | null {
  const snapshot = useWindowOwnershipSnapshot()
  const tabRef = useMemo(() => currentWindowWorkspaceRef(snapshot), [snapshot])
  const botsEnabled = useBotsEnabled()
  const mayBeAgent = botsEnabled && workspaceMayHaveAgent(tabRef?.workspaceKey ?? null)
  const bots = useBots(mayBeAgent)
  const resolvedAgent = useMemo(
    () =>
      mayBeAgent && tabRef ? resolveWorkspaceAgent(bots, tabRef.workspaceKey, tabRef.hostId) : null,
    [mayBeAgent, tabRef, bots]
  )
  const groups = useBotGroups(mayBeAgent && resolvedAgent === null)
  const hostIdForBot = tabRef?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const botHostDown = useBotHostDown(hostIdForBot)
  const readListed = useCallback(
    () => (mayBeAgent && tabRef ? readBotHostListed(tabRef.hostId) : true),
    [mayBeAgent, tabRef]
  )
  const readListFailed = useCallback(
    () => (mayBeAgent && tabRef ? readBotHostListFailed(tabRef.hostId) : false),
    [mayBeAgent, tabRef]
  )
  const botHostListed = useSyncExternalStore(subscribeToBotChanges, readListed, readListed)
  const botHostListFailed = useSyncExternalStore(
    subscribeToBotChanges,
    readListFailed,
    readListFailed
  )

  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const projectGroups = useAppStoreKey(
    'projectGroups',
    (projectGroups) => projectGroups ?? EMPTY_PROJECT_GROUPS
  )
  const allWorktrees = useAllWorktrees()
  const repos = useAppStoreKey('repos')
  const repoMap = useRepoMap()
  const repoOf = useMemo(() => createHostScopedRepoOf(repos, repoMap), [repos, repoMap])
  const discoveryCompleted = useAppStoreKey('startupWorktreeRefreshCompleted')

  const tabIdentity = tabRef ? `${tabRef.hostId}|${tabRef.workspaceKey}` : null
  const [rememberedEntry, setRememberedEntry] = useState<{
    key: string
    source: RememberedTabWindowSource
  } | null>(null)
  const remembered =
    tabIdentity && rememberedEntry?.key === tabIdentity ? rememberedEntry.source : null

  const scope = useMemo(
    () =>
      resolveTabWindowSidebarScope({
        tabRef,
        botsEnabled,
        bots,
        groups,
        botHostListed,
        botHostListFailed,
        botHostDown: mayBeAgent ? botHostDown : null,
        folderWorkspaces,
        projectGroups,
        worktrees: allWorktrees,
        repoOf,
        discoveryCompleted,
        remembered
      }),
    [
      tabRef,
      botsEnabled,
      bots,
      groups,
      botHostListed,
      botHostListFailed,
      mayBeAgent,
      botHostDown,
      folderWorkspaces,
      projectGroups,
      allWorktrees,
      repoOf,
      discoveryCompleted,
      remembered
    ]
  )

  useEffect(() => {
    if (!tabIdentity) {
      return
    }
    const nextSource: RememberedTabWindowSource | null =
      scope.kind === 'bot' && scope.name
        ? { kind: 'bot', name: scope.name }
        : scope.kind === 'workspace' && scope.name
          ? { kind: 'workspace', name: scope.name }
          : null
    if (!nextSource) {
      return
    }
    setRememberedEntry((prev) =>
      prev &&
      prev.key === tabIdentity &&
      prev.source.kind === nextSource.kind &&
      prev.source.name === nextSource.name
        ? prev
        : { key: tabIdentity, source: nextSource }
    )
  }, [tabIdentity, scope])

  const botScopedClaims = useMemo(() => (scope.kind === 'bot' ? [scope.claim] : undefined), [scope])

  // null means the shortcut arrived before the tab had a source identity.
  const [focusSource, setFocusSource] = useState<string | null>()
  useLayoutEffect(() => {
    const cancel = () => setFocusSource(undefined)
    if (shortcutsOnly || scope.kind !== 'pending') {
      cancel()
      return
    }
    return watchSidebarInput(cancel, (event) => {
      if (readWorktreeListShortcut(event, true) === 'focus') {
        event.preventDefault()
        setFocusSource(tabIdentity)
      } else {
        cancel()
      }
    })
  }, [scope.kind, shortcutsOnly, tabIdentity])

  if (shortcutsOnly) {
    return botScopedClaims ? (
      <SidebarBotShortcuts
        botScoped
        botsShown={false}
        tabScoped
        scopedClaims={botScopedClaims}
        onOpenBot={onOpenBot}
      />
    ) : null
  }

  if (scope.kind === 'pending') {
    return <div data-scoped-window-sidebar="" className="flex min-h-0 flex-1 flex-col pt-1" />
  }

  if (scope.kind === 'bot' && botScopedClaims) {
    return (
      <SidebarBotsSection.WithFallback
        fallback={<SidebarLoadingStatus section="bots" />}
        onOpenBot={onOpenBot}
        windowScoped
        tabScoped
        scopedClaims={botScopedClaims}
      />
    )
  }

  if (scope.kind === 'floating' || scope.kind === 'unavailable') {
    return <TabWindowFallbackSidebar scope={scope} />
  }

  return (
    <ScopedWindowSidebarList
      {...listProps}
      focusOnMount={focusSource === tabIdentity || focusSource === null}
    />
  )
}
