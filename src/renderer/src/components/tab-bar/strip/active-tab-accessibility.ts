import { createContext, use } from 'react'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import {
  resolveWorktreeBranchLabel,
  resolveWorktreeDisplayName
} from '@/lib/workspace/display/worktree-default-display-name'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import type { TabDragItemData } from '../../tab-group/drag/tab-drag-data'

export const ActiveTabWorkspace = createContext<string | null>(null)

export function useActiveTabWorkspace(worktreeId: string, groupId: string): string | null {
  const enabled = useAppStoreKeyWhen(
    getRendererAppPlatform() === 'darwin' && !isWebClientLocation(),
    'settings',
    (settings) => settings?.macTabAccessibilityContext === true,
    false
  )
  // A background window retains a selected tab. Use main's window signal so a focused
  // browser guest still counts, while a hidden or minimized window drops its context.
  const foreground = useWindowActive(enabled)
  return useAppStoreFieldsWhen(
    foreground,
    [
      'activeView',
      'activePendingCreationId',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'activeGroupIdByWorktree',
      'activeRepoId',
      'repos',
      'projectGroups',
      'worktreesByRepo',
      'detectedWorktreesByRepo',
      'folderWorkspaces',
      'floatingWorkspacePath'
    ],
    (state) => {
      // A split selects one tab per group. Only the front group names the current destination.
      const focused = state.activeGroupIdByWorktree[worktreeId] ?? worktreeId
      if (
        state.activeView !== 'terminal' ||
        state.activePendingCreationId ||
        state.activeWorktreeId !== worktreeId ||
        focused !== groupId
      ) {
        return null
      }
      const workspace = selectKnownWorktreeById(state, worktreeId)
      if (!workspace) {
        return ''
      }
      const projectId = projectGroupIdFromRepoId(workspace.repoId)
      const project = projectId
        ? findIndexedProjectGroupOwner(state.projectGroups, projectId, workspace.hostId)?.name
        : selectRepoByIdForActiveWorkspace(state, workspace.repoId)?.displayName
      const parts = [
        project,
        resolveWorktreeDisplayName(workspace),
        resolveWorktreeBranchLabel(workspace)
      ]
      return [...new Set(parts.filter(Boolean))].join(', ')
    },
    null
  )
}

export function tabAccessibleName(...parts: (string | null | undefined | false)[]): string {
  return parts.filter(Boolean).join(', ')
}

export function useActiveTabPrefix(
  active: boolean,
  kind: TabDragItemData['tabType'],
  agent?: string | null,
  executionHostId?: string
): string | undefined {
  const workspace = active ? use(ActiveTabWorkspace) : null
  const t = useTranslate()
  if (workspace === null) {
    return undefined
  }
  const surface = tabSurfaceLabel(kind, t)
  return tabAccessibleName(
    t('settings.appearance.tabContext.active', 'Active tab'),
    surface,
    agent && getAgentLabel(agent, executionHostId),
    workspace
  )
}

function tabSurfaceLabel(kind: TabDragItemData['tabType'], t: Translate): string {
  switch (kind) {
    case 'agent-session':
    case 'room':
      return t('agentPicker.surfaceChat', 'Chat')
    case 'terminal':
      return t('tabHoverCard.terminal', 'Terminal')
    case 'editor':
      return t('tabHoverCard.editor', 'Editor')
    case 'browser':
      return t('tabHoverCard.browser', 'Browser')
    case 'simulator':
      return t('components.tabGroup.splitPaneLanding.mobileEmulator', 'Mobile emulator')
  }
}
