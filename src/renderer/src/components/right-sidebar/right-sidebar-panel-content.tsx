import { useCallback, useMemo, useRef, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { EmptyFileExplorer } from './file-explorer/panel/EmptyFileExplorer'
import { lazyWithPreload as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { ActiveRightSidebarTab } from '#shared/ui-chrome/ui-chrome-types'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { FileExplorer, rightSidebarPanelLoaders } from './right-sidebar-panel-loaders'
import { RightSidebarPanelLoadingState } from './RightSidebarPanelLoadingState'
import { useRightSidebarProjectBotContext } from './activity-bar/use-right-sidebar-project-bot'
import {
  SourceControlScopeProvider,
  type SourceControlScope
} from './source-control/panel/worktree-scope'

const LinkedFolderList = lazy(() => import('./file-explorer/panel/LinkedFolderList'))
const FolderWorkspaceSourceControl = lazy(rightSidebarPanelLoaders.folderSourceControl)
const SourceControl = lazy(rightSidebarPanelLoaders.sourceControl)
const ChecksPanel = lazy(rightSidebarPanelLoaders.checks)
const PortsPanel = lazy(rightSidebarPanelLoaders.ports)
const AiVaultSidebarPanel = lazy(rightSidebarPanelLoaders.vault)
const FolderWorkspaceWorktreesPanel = lazy(rightSidebarPanelLoaders.workspaces)
const FolderWorkspacePrChecksPanel = lazy(rightSidebarPanelLoaders.prChecks)
const BotActivityPanel = lazy(rightSidebarPanelLoaders.botActivity)
const BotConnectorsPanel = lazy(rightSidebarPanelLoaders.botConnectors)
const BotChatsPanel = lazy(rightSidebarPanelLoaders.botChats)
const BotPeoplePanel = lazy(rightSidebarPanelLoaders.botPeople)

function ExplorerPanel({
  fallback,
  recoveryEnabled,
  targetWorktreeId,
  placementWorkspaceId
}: {
  fallback: React.ReactNode
  recoveryEnabled: boolean
  targetWorktreeId?: string | null
  placementWorkspaceId?: string | null
}): React.JSX.Element {
  const hasWorkspace = useAppStoreKey('activeWorktreeId', (id) => id !== null)
  // Only a committed explorer has SSH generations and cache guards to retain across ownership gaps.
  const [mounted, setMounted] = useState(false)
  const returnFocus = useRef(false)
  const onMount = useCallback(() => {
    setMounted(true)
    if (returnFocus.current) {
      returnFocus.current = false
      document.querySelector<HTMLElement>('[data-orca-explorer-shell]')?.focus()
    }
  }, [])
  const linkedFolder = useAppStoreFields(
    ['linkedExplorerFolder', 'activeWorktreeId', 'rightSidebarRouteRequestId'],
    ({ linkedExplorerFolder: folder, activeWorktreeId, rightSidebarRouteRequestId }) =>
      folder?.shownInWorktreeId === activeWorktreeId &&
      folder?.routeRequestId === rightSidebarRouteRequestId
        ? folder
        : null
  )
  if (linkedFolder) {
    return (
      <LinkedFolderList.WithFallback
        folder={linkedFolder}
        onExit={() => {
          returnFocus.current = true
          appStoreActions.setRightSidebarTab('explorer')
        }}
        fallback={fallback}
        recoveryEnabled={recoveryEnabled}
      />
    )
  }
  return hasWorkspace || mounted ? (
    <FileExplorer.WithFallback
      onMount={onMount}
      targetWorktreeId={targetWorktreeId}
      placementWorkspaceId={placementWorkspaceId}
      fallback={fallback}
      recoveryEnabled={recoveryEnabled && hasWorkspace}
    />
  ) : (
    <EmptyFileExplorer />
  )
}

type RightSidebarPanelContentProps = {
  effectiveTab: ActiveRightSidebarTab
  hidden: boolean
  tabTitle: string | undefined
  rightSidebarOpen: boolean
  focusVaultSearch: boolean
  onVaultSearchFocusHandled: () => void
}

export function RightSidebarPanelContent({
  effectiveTab,
  hidden,
  tabTitle,
  rightSidebarOpen,
  focusVaultSearch,
  onVaultSearchFocusHandled
}: RightSidebarPanelContentProps): React.JSX.Element {
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const isFolderWorkspace = useAppStoreKey('activeWorkspaceKey', (activeWorkspaceKey) =>
    activeWorkspaceKey ? physicalWorkspaceOf(activeWorkspaceKey).startsWith('folder:') : false
  )
  const projectBotContext = useRightSidebarProjectBotContext(rightSidebarOpen)
  const projectBotHomeWorktree =
    projectBotContext?.mode === 'bot-home' ? projectBotContext.targetWorktree : null
  const projectBotHomeRepo =
    projectBotContext?.mode === 'bot-home' ? projectBotContext.targetRepo : null
  const projectBotSourceControlOwner = useMemo<SourceControlScope | null>(
    () =>
      projectBotHomeWorktree && projectBotHomeRepo && activeWorktreeId
        ? {
            worktree: projectBotHomeWorktree,
            worktreeId: projectBotHomeWorktree.id,
            repoId: projectBotHomeRepo.id,
            repo: projectBotHomeRepo,
            executionHostId: getWorktreeExecutionHostId(projectBotHomeWorktree, projectBotHomeRepo),
            attachedAt: 0,
            placementWorkspaceId: activeWorktreeId,
            presentation: 'panel'
          }
        : null,
    [projectBotHomeWorktree, projectBotHomeRepo, activeWorktreeId]
  )
  const loading = {
    fallback: <RightSidebarPanelLoadingState tab={effectiveTab} title={tabTitle} />,
    recoveryEnabled: rightSidebarOpen
  }
  return (
    <div
      className={hidden ? 'hidden' : 'flex min-h-0 flex-1 flex-col overflow-hidden'}
      // Bot panel rows open their hover cards outside this rect's left edge, covering nothing in it.
      data-right-sidebar-panel={hidden ? undefined : ''}
    >
      {effectiveTab === 'explorer' && (
        <ExplorerPanel
          {...loading}
          targetWorktreeId={projectBotHomeWorktree?.id ?? null}
          placementWorkspaceId={projectBotHomeWorktree ? activeWorktreeId : null}
        />
      )}
      {effectiveTab === 'source-control' &&
        (projectBotSourceControlOwner ? (
          <SourceControlScopeProvider
            owner={projectBotSourceControlOwner}
            active={rightSidebarOpen}
          >
            <SourceControl.WithFallback {...loading} />
          </SourceControlScopeProvider>
        ) : isFolderWorkspace ? (
          rightSidebarOpen && <FolderWorkspaceSourceControl.WithFallback {...loading} />
        ) : (
          <SourceControl.WithFallback {...loading} />
        ))}
      {effectiveTab === 'checks' && <ChecksPanel.WithFallback {...loading} />}
      {/* SSH forwarding needs raw ports.detect data absent from the workspace-scoped status popover. */}
      {effectiveTab === 'ports' && (
        <PortsPanel.WithFallback
          {...loading}
          isVisible={rightSidebarOpen && effectiveTab === 'ports'}
          workspaceIdOverride={projectBotHomeWorktree?.id ?? null}
          workspaceExecutionHostIdOverride={
            projectBotHomeWorktree
              ? getWorktreeExecutionHostId(projectBotHomeWorktree, projectBotHomeRepo ?? undefined)
              : null
          }
        />
      )}
      {effectiveTab === 'vault' && (
        <AiVaultSidebarPanel.WithFallback
          {...loading}
          focusSearch={focusVaultSearch}
          onFocusSearchHandled={onVaultSearchFocusHandled}
        />
      )}
      {effectiveTab === 'workspaces' && <FolderWorkspaceWorktreesPanel.WithFallback {...loading} />}
      {effectiveTab === 'pr-checks' && (
        <FolderWorkspacePrChecksPanel.WithFallback
          {...loading}
          isVisible={rightSidebarOpen && effectiveTab === 'pr-checks'}
        />
      )}
      {effectiveTab === 'bot-activity' && <BotActivityPanel.WithFallback {...loading} />}
      {effectiveTab === 'bot-connectors' && <BotConnectorsPanel.WithFallback {...loading} />}
      {effectiveTab === 'bot-chats' && <BotChatsPanel.WithFallback {...loading} />}
      {effectiveTab === 'bot-people' && <BotPeoplePanel.WithFallback {...loading} />}
      {/* Plugin panels render in RetainedPluginPanels, which can keep one alive while hidden. */}
    </div>
  )
}
