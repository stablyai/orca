import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { alwaysOpenForEdit, answerOpenForEditPrompt } from '@/lib/perforce-open-for-edit-prompt'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

/** The `perforce-open-for-edit` modal: saving a read-only Perforce file first opens it for edit. */
export default function PerforceOpenForEditDialog() {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const path = typeof modalData.path === 'string' ? modalData.path : ''
  const decide = (open: boolean): void => {
    answerOpenForEditPrompt(open)
    closeModal()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && decide(false)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('perforce.ui.openForEditBeforeSaveTitle', 'Open for edit in Perforce?')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'perforce.ui.saveNeedsOpenForEdit',
              '{{path}} is not opened for edit in Perforce. Open it for edit and save? Settings › Perforce can open files automatically instead of asking.',
              { path }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={() => decide(false)}>
            {t('perforce.ui.cancel', 'Cancel')}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              alwaysOpenForEdit().catch((error: unknown) =>
                toast.error(error instanceof Error ? error.message : String(error))
              )
              closeModal()
            }}
          >
            {t('perforce.ui.alwaysOpenForEdit', 'Always open for edit')}
          </Button>
          <Button autoFocus onClick={() => decide(true)}>
            {t('perforce.ui.openForEdit', 'Open for edit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
