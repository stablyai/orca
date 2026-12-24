import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'

/** Dismissible loading dialog shown while a lazy bot connector setup dialog chunk imports. */
export function ConnectorSetupLoadingDialog({
  title,
  onCancel
}: {
  title: string
  onCancel: () => void
}): React.JSX.Element {
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        <div
          role="status"
          aria-busy="true"
          className="flex min-h-[120px] items-center justify-center py-6 text-muted-foreground"
        >
          <LoadingSpinner className="size-4" />
        </div>
      </DialogContent>
    </Dialog>
  )
}
