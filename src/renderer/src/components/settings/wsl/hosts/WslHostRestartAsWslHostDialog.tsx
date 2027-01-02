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

/** Restarting an SSH-started server as a WSL host ends what runs on it, so the user confirms. */
export function WslHostRestartAsWslHostDialog({
  hostName,
  onOpenChange,
  onConfirm
}: {
  /** The host to restart; null keeps the dialog closed. */
  hostName: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={hostName !== null} onOpenChange={onOpenChange}>
      <DialogContent size="confirm" showCloseButton scrollable>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.wslHosts.restartAsWslHost.title', 'Restart as WSL host?')}
          </DialogTitle>
          <DialogDescription className="break-words">
            {t(
              'auto.components.settings.wslHosts.restartAsWslHost.closeChatsFirst',
              'Ends every terminal on {{host}}, including ones an SSH host opened, then restarts Orca’s server as a WSL host. Close running chats first: a running chat is ended too, or keeps the server from restarting.',
              { host: hostName ?? '' }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t('auto.components.settings.wslHosts.restartAsWslHost.cancel', 'Cancel')}
          </Button>
          <Button variant="destructive" size="sm" onClick={onConfirm}>
            {t(
              'auto.components.settings.wslHosts.restartAsWslHost.action',
              'End terminals and restart'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
