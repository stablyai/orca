import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { VmRecipeShortcutModalData } from '@/hooks/app-commands/new-vm-workspace-command'

export default function VmRecipeShortcutDialog(): React.JSX.Element {
  const t = useTranslate()
  // Only the native shortcut opens this dialog and supplies its options.
  const { projectName, recipes, choose } = useAppStoreKey('modalData') as VmRecipeShortcutModalData
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          appStoreActions.closeModal()
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>{t('workspace.vmShortcut.chooseRecipe', 'Choose a VM recipe')}</DialogTitle>
          <DialogDescription>
            {t(
              'workspace.vmShortcut.chooseRecipeDescription',
              'New VM workspaces for {{projectName}} will use this recipe.',
              { projectName }
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {recipes.map(({ id, name }) => (
            <Button
              key={id}
              type="button"
              variant="outline"
              className="justify-start"
              onClick={() => choose(id)}
            >
              {name}
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
