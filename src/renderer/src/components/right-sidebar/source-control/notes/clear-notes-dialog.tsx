import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useDialogFocusReturn } from '@/components/dismiss/use-dialog-focus-return'
import { useTranslate } from '@/i18n/use-translate'

export function ClearNotesDialog({
  open,
  description,
  count,
  isClearing,
  onDismiss,
  onConfirm
}: {
  open: boolean
  description: string
  count: number
  isClearing: boolean
  onDismiss: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const returnFocus = useDialogFocusReturn(open)
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isClearing) {
          onDismiss()
        }
      }}
    >
      <DialogContent className="max-w-md" onCloseAutoFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle className="text-sm">
            {t('auto.components.right.sidebar.SourceControl.574d2f4413', 'Clear Notes')}
          </DialogTitle>
          <DialogDescription size="compact">{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDismiss} disabled={isClearing}>
            {t('auto.components.right.sidebar.SourceControl.05bb8f4a48', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={onConfirm}
            disabled={isClearing || count === 0}
          >
            <Trash2 className="size-4" />
            {t('auto.components.right.sidebar.SourceControl.574d2f4413', 'Clear Notes')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
