import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useDialogFocusReturn } from '@/components/dismiss/use-dialog-focus-return'
import { useTranslate } from '@/i18n/use-translate'

export function BaseRefDialog({
  open,
  onOpenChange,
  children
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const returnFocus = useDialogFocusReturn(open)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[min(85vh,36rem)] max-w-xl flex-col overflow-hidden"
        onCloseAutoFocus={returnFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-sm">
            {t('auto.components.right.sidebar.SourceControl.476b77745b', 'Change Base Ref')}
          </DialogTitle>
          <DialogDescription size="compact">
            {t(
              'auto.components.right.sidebar.SourceControl.c9ad22888e',
              'Pick the branch compare target for this repository.'
            )}
          </DialogDescription>
        </DialogHeader>
        {/* Why: overflow clips the search field's 3px focus ring; -m-1/p-1 makes room without shifting it. */}
        <div className="-m-1 min-h-0 overflow-y-auto p-1 scrollbar-sleek">{children}</div>
      </DialogContent>
    </Dialog>
  )
}
