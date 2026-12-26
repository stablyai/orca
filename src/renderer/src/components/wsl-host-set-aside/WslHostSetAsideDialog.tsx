import type React from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'

/** Asks before Orca sets an earlier server's files aside; a refusal stays here, ready to retry. */
export function WslHostSetAsideDialog({
  distro,
  connecting = false,
  refusal = null,
  onOpenChange,
  onConfirm
}: {
  /** Null keeps the dialog closed. */
  distro: string | null
  connecting?: boolean
  refusal?: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={distro !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>
            {t('sidebar.wslHosts.setAside.title', 'Set aside old server files?')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'sidebar.wslHosts.setAside.description',
              'Orca can’t tell whether an earlier server in {{distro}} has stopped. If it has, Orca sets that server’s leftover files aside and connects. Nothing is deleted, and nothing running is stopped.',
              { distro: distro ?? '' }
            )}
          </DialogDescription>
        </DialogHeader>
        {refusal ? (
          <p role="alert" className="text-xs text-destructive wrap-anywhere select-text">
            {refusal}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t('sidebar.wslHosts.setAside.cancel', 'Cancel')}
          </Button>
          <Button type="button" size="sm" disabled={connecting} onClick={onConfirm}>
            {connecting ? <LoadingSpinner className="size-3" /> : null}
            {t('sidebar.wslHosts.setAside.action', 'Set aside and connect')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
