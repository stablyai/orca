import { WorktreeJumpPalette } from '@/components/worktree-jump/worktree-jump-palette-preload'
import { NewWorkspaceComposerModal } from '@/app-shell/workspace-creation/new-workspace-composer-modal-preload'
import { StartPage } from '@/app-shell/workspace-creation/start-page-preload'
import { WorktreeTitleInlineRenameEditor } from '@/components/sidebar/workspace-card/identity/worktree-title-rename-editor-preload'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePreloadAfterInputQuiet } from '../startup/use-preload-after-input-quiet'
import { QuickOpen } from './app-root-lazy-surfaces'

/** Warm what a shortcut or double-click opens, so the first letters typed land in it. */
export function useWorkspaceDialogPreloads(persistedUIReady: boolean): void {
  // A profile with no workspaces has nothing to jump to, open or rename; warm those once one exists.
  const hasRepos = useAppStoreKey('repos', (repos) => repos.length > 0)
  const hasFolderWorkspaces = useAppStoreKey(
    'folderWorkspaces',
    (folderWorkspaces) => folderWorkspaces.length > 0
  )
  const hasWorkspaces = persistedUIReady && (hasRepos || hasFolderWorkspaces)
  usePreloadAfterInputQuiet(WorktreeJumpPalette.preload, hasWorkspaces)
  usePreloadAfterInputQuiet(QuickOpen.preload, hasWorkspaces)
  usePreloadAfterInputQuiet(WorktreeTitleInlineRenameEditor.preload, hasWorkspaces)
  const opensStartPage = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalUnifiedSidebar === true
  )
  usePreloadAfterInputQuiet(NewWorkspaceComposerModal.preload, persistedUIReady)
  usePreloadAfterInputQuiet(StartPage.preload, persistedUIReady && opensStartPage)
}
