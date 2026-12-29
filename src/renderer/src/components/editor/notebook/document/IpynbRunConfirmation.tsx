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

/** Asks before a notebook's code first runs on this computer. */
export function IpynbRunConfirmation({
  open,
  onCancel,
  onConfirm
}: {
  open: boolean
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onCancel()
        }
      }}
    >
      <DialogContent surface="security" className="max-w-md sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-sm">
            {t('auto.components.editor.IpynbViewer.9e06ae5d36', 'Run Notebook Code?')}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {t(
              'auto.components.editor.IpynbViewer.10ed04a685',
              'Notebook cells execute local Python on this machine from the notebook folder. Only run cells from files you trust.'
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            {t('auto.components.editor.IpynbViewer.7f0d7077c6', 'Cancel')}
          </Button>
          <Button type="button" size="sm" autoFocus onClick={onConfirm}>
            {t('auto.components.editor.IpynbViewer.859bf9fc21', 'Run cell')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
