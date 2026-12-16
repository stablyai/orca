import { useMemo } from 'react'
import { toast } from 'sonner'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import {
  findAmbiguousWorktreeIds,
  findDuplicateIds,
  getPaletteOwnershipWorktreeIds,
  isUnifiedTabOwnedByWorktree
} from '@/lib/workspace/ownership/unified-tab-host-ownership'
import {
  getPaletteWorktreeExecutionHostId,
  isPaletteCurrentWorktree
} from '@/lib/workspace/search/palette-repo-resolution'
import { isWorkspaceTabContentType } from '@/lib/workspace/search/tabs/workspace-tab-palette-content-type'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { projectedStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import type { Worktree } from '../../../../../shared/worktree/types'
import { resolveUnifiedTabLabel } from '../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import {
  toVisibleTabType,
  type Tab
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { activateOpenTabSearchResult } from '../create-entry/open-tab-selection-routing'

type StripState = Pick<
  AppState,
  | 'unifiedTabsByWorktree'
  | 'groupsByWorktree'
  | 'worktreesByRepo'
  | 'folderWorkspaces'
  | 'detectedWorktreesByRepo'
  | 'floatingWorkspacePath'
  | 'repos'
  | 'projectGroups'
>
type WorkspaceTab = {
  key: string
  tab: Tab
  worktree: Worktree
  ownerLabel: string
  executionHostId: ExecutionHostId
}

function collectWorkspaceTabs(state: StripState): WorkspaceTab[] {
  const ambiguousWorktreeIds = findAmbiguousWorktreeIds(getPaletteOwnershipWorktreeIds(state))
  const reposByHost = new Map(
    state.repos.map((repo) => [
      composeWorktreeHostIdentity(getRepoExecutionHostId(repo), repo.id),
      repo
    ])
  )
  const reposById = new Map(state.repos.map((repo) => [repo.id, repo]))
  const items: WorkspaceTab[] = []
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    const tabsById = new Map(tabs.map((tab) => [tab.id, tab]))
    const duplicateTabIds = findDuplicateIds(tabs)
    for (const group of state.groupsByWorktree[worktreeId] ?? []) {
      for (const tabId of group.tabOrder) {
        const tab = tabsById.get(tabId)
        if (!tab || duplicateTabIds.has(tabId) || tab.groupId !== group.id) {
          continue
        }
        const worktree = findKnownWorktreeById(state, worktreeId, tab.executionHostId)
        if (
          !worktree ||
          isWorktreeRetiredByRemoval(worktree) ||
          !isUnifiedTabOwnedByWorktree(tab, worktree, ambiguousWorktreeIds)
        ) {
          continue
        }
        const repoOnHost = worktree.hostId
          ? reposByHost.get(composeWorktreeHostIdentity(worktree.hostId, worktree.repoId))
          : reposById.get(worktree.repoId)
        const executionHostId =
          tab.executionHostId ??
          getPaletteWorktreeExecutionHostId(worktree) ??
          getWorktreeExecutionHostId(worktree, repoOnHost)
        const repo =
          reposByHost.get(composeWorktreeHostIdentity(executionHostId, worktree.repoId)) ??
          repoOnHost
        const name = resolveWorktreeDisplayName(worktree)
        const repoName = repo?.displayName
        items.push({
          key: JSON.stringify([executionHostId, worktree.id, tab.id]),
          tab,
          worktree,
          ownerLabel: repoName && repoName !== name ? `${repoName} / ${name}` : name,
          executionHostId
        })
      }
    }
  }
  return items
}

function activeBrowserPageId(worktreeId: string, browserId: string): string {
  const { browserTabsByWorktree, browserPagesByWorkspace } = useAppStore.getState()
  const browser = browserTabsByWorktree[worktreeId]?.find((entry) => entry.id === browserId)
  return browser?.activePageId ?? browserPagesByWorkspace[browserId]?.[0]?.id ?? ''
}

function selectWorkspaceTab({ tab, executionHostId }: WorkspaceTab): void {
  const { worktreeId, contentType, groupId, entityId, id: tabId } = tab
  const owner = { worktreeId, executionHostId }
  const target = { ...owner, groupId, tabId, entityId }
  const result = isWorkspaceTabContentType(contentType)
    ? activateOpenTabSearchResult({ ...target, source: 'workspace', contentType })
    : contentType === 'simulator'
      ? activateOpenTabSearchResult({ ...owner, source: 'simulator', tabId })
      : activateOpenTabSearchResult({
          ...owner,
          source: 'browser',
          workspaceId: entityId,
          pageId: activeBrowserPageId(worktreeId, entityId)
        })

  if (result.status === 'activated') {
    result.focus?.()
  } else if (result.status === 'failed') {
    toast.error(result.message)
  }
}

function WorkspaceTabsStripContent(): React.JSX.Element | null {
  const t = useTranslate()
  const state = useAppStoreFields(
    [
      'unifiedTabsByWorktree',
      'groupsByWorktree',
      'worktreesByRepo',
      'folderWorkspaces',
      'detectedWorktreesByRepo',
      'floatingWorkspacePath',
      'repos',
      'projectGroups'
    ],
    // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- The opt-in strip uses every workspace’s tabs and group order.
    useShallow((s) => s)
  )
  const { activeWorktreeId, activeWorkspaceExecutionHostId, activeTabType, activeGroupId } =
    useAppStoreFields(
      [
        'activeWorktreeId',
        'activeWorkspaceExecutionHostId',
        'activeTabType',
        'activeGroupIdByWorktree'
      ],
      useShallow((s) => ({
        activeWorktreeId: s.activeWorktreeId,
        activeWorkspaceExecutionHostId: s.activeWorkspaceExecutionHostId,
        activeTabType: s.activeTabType,
        activeGroupId: s.activeWorktreeId
          ? s.activeGroupIdByWorktree[s.activeWorktreeId]
          : undefined
      }))
    )
  const generatedTitles = useAppStoreKey(
    'settings',
    (settings) => settings?.tabAutoGenerateTitle === true
  )
  const chatNames = useStructuredChatTabNames()
  const items = useMemo(() => collectWorkspaceTabs(state), [state])
  const activeTabId = activeWorktreeId
    ? state.groupsByWorktree[activeWorktreeId]?.find((group) => group.id === activeGroupId)
        ?.activeTabId
    : null

  if (items.length === 0) {
    return null
  }
  return (
    <nav
      aria-label={t('workbench.workspaceTabs.label', 'Tabs across workspaces')}
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-background px-2 py-1"
    >
      {items.map((item) => {
        const { tab, worktree, ownerLabel } = item
        const title =
          tab.contentType === 'agent-session'
            ? projectedStructuredChatTabName(tab, chatNames)
            : resolveUnifiedTabLabel(tab, generatedTitles)
        const active =
          tab.id === activeTabId &&
          toVisibleTabType(tab.contentType) === activeTabType &&
          isPaletteCurrentWorktree(worktree, activeWorktreeId, activeWorkspaceExecutionHostId)
        return (
          <Button
            key={item.key}
            type="button"
            variant={active ? 'secondary' : 'ghost'}
            size="menu"
            aria-current={active ? 'true' : undefined}
            title={`${title} — ${ownerLabel}`}
            className="min-w-0 max-w-56 shrink-0"
            onClick={() => selectWorkspaceTab(item)}
          >
            <span className="flex min-w-0 flex-col items-start leading-tight">
              <bdi className="max-w-full truncate">{title}</bdi>
              <bdi className="max-w-full truncate text-muted-foreground">{ownerLabel}</bdi>
            </span>
          </Button>
        )
      })}
    </nav>
  )
}

export function WorkspaceTabsStrip(): React.JSX.Element | null {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.showTabsAcrossWorkspaces === true
  )
  return enabled ? <WorkspaceTabsStripContent /> : null
}
