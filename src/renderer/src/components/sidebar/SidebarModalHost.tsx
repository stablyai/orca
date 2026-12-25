import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { CommandDialog, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import type { VmRecipeShortcutModalData } from '@/hooks/app-commands/new-vm-workspace-command'

const WorktreeMetaDialog = lazyWithRetry(
  () => import('./workspace-card/metadata/WorktreeMetaDialog')
)
const RemoveFolderDialog = lazyWithRetry(
  () => import('./workspace-actions/deletion/RemoveFolderDialog')
)
const SleepTwinWorkspaceDialog = lazyWithRetry(
  () => import('./workspace-actions/sleep/SleepTwinWorkspaceDialog')
)
const WorktreeVisibilityDialog = lazyWithRetry(
  () => import('./workspace-visibility/dialog/WorktreeVisibilityDialog')
)
const ForgetSshWorkspaceDialog = lazyWithRetry(
  () => import('./workspace-actions/deletion/ForgetSshWorkspaceDialog')
)
const WslDriveUncConversionDialog = lazyWithRetry(
  () => import('../wsl-drive-project/WslDriveUncConversionDialog')
)

/** Sidebar modal flows, hosted at the app root: Settings opens some while no sidebar is mounted. */
export function SidebarModalHost(): React.JSX.Element {
  const activeModal = useAppStoreKey('activeModal')
  return (
    <React.Suspense fallback={null}>
      {activeModal === 'edit-meta' ? <WorktreeMetaDialog /> : null}
      {activeModal === 'confirm-remove-folder' ? <RemoveFolderDialog /> : null}
      {activeModal === 'confirm-sleep-twin' ? <SleepTwinWorkspaceDialog /> : null}
      {activeModal === 'worktree-visibility' ? <WorktreeVisibilityDialog /> : null}
      {activeModal === 'forget-ssh-workspace' ? <ForgetSshWorkspaceDialog /> : null}
      {activeModal === 'wsl-drive-unc-convert' ? <WslDriveUncConversionDialog /> : null}
      {activeModal === 'choose-vm-recipe' ? <VmRecipeShortcutDialog /> : null}
    </React.Suspense>
  )
}

function isRecipeChoice(data: Record<string, unknown>): data is VmRecipeShortcutModalData {
  return (
    typeof data.choose === 'function' &&
    Array.isArray(data.recipes) &&
    data.recipes.every((item) => typeof item?.id === 'string' && typeof item.name === 'string')
  )
}

function VmRecipeShortcutDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const data = useAppStoreKey('modalData')
  if (!isRecipeChoice(data)) {
    return null
  }
  const { recipes, choose } = data
  const title = t('workspace.vmShortcut.chooseRecipe', 'Choose a VM recipe')
  return (
    <CommandDialog
      open
      title={title}
      description={title}
      commandProps={{ tabIndex: 0 }}
      onOpenChange={(open) => {
        if (!open) {
          appStoreActions.closeModal()
        }
      }}
    >
      <CommandList>
        <CommandGroup heading={title}>
          {recipes.map(({ id, name }) => (
            <CommandItem key={id} value={id} onSelect={choose}>
              {name}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  )
}
