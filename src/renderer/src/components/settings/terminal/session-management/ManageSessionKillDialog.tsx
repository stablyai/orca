import { LoaderCircle } from 'lucide-react'
import type { PtyManagementSession } from '../../../../../../preload/api/terminal/pty-management-api'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

export type PendingSessionKill =
  | { scope: 'session'; session: PtyManagementSession }
  | { scope: 'olderHosts'; sessions: PtyManagementSession[] }

type ManageSessionKillDialogProps = {
  pending: PendingSessionKill | null
  isBusy: boolean
  onCancel: () => void
  onConfirm: (confirmed: PendingSessionKill) => void
}

export function ManageSessionKillDialog({
  pending,
  isBusy,
  onCancel,
  onConfirm
}: ManageSessionKillDialogProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (open) {
          return
        }
        // Keep destructive-operation progress open until the daemon responds.
        if (isBusy) {
          return
        }
        onCancel()
      }}
    >
      <DialogContent
        className="max-w-md"
        showCloseButton={!isBusy}
        onPointerDownOutside={(event) => {
          if (isBusy) {
            event.preventDefault()
          }
        }}
        onEscapeKeyDown={(event) => {
          if (isBusy) {
            event.preventDefault()
          }
        }}
      >
        {pending ? (
          <>
            <DialogHeader>
              <DialogTitle className="text-sm">
                {pending.scope === 'olderHosts'
                  ? t(
                      'settings.terminal.manageSessions.stopOlderHostsTitle',
                      'Stop all sessions on older hosts?'
                    )
                  : t(
                      'auto.components.settings.ManageSessionKillDialog.87dcafc85c',
                      'Kill this session?'
                    )}
              </DialogTitle>
              {pending.scope === 'olderHosts' ? (
                <DialogDescription className="text-xs">
                  {t(
                    'settings.terminal.manageSessions.stopOlderHostsDescription',
                    'Force-quits every listed session on an older terminal host and its agents, including ones with an open tab. Any unsaved work is lost. This can’t be undone.'
                  )}
                </DialogDescription>
              ) : (
                <DialogDescription className="text-xs">
                  {t('auto.components.settings.ManageSessionKillDialog.8401328fed', 'Force-quits')}{' '}
                  <span className="font-medium text-foreground">{pending.session.sessionId}</span>
                  {t(
                    'auto.components.settings.ManageSessionKillDialog.ad9832aa26',
                    ". Any unsaved work in that pane is lost. This can't be undone."
                  )}
                </DialogDescription>
              )}
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={onCancel} disabled={isBusy}>
                {t('auto.components.settings.ManageSessionKillDialog.6bf4627168', 'Cancel')}
              </Button>
              <Button variant="destructive" onClick={() => onConfirm(pending)} disabled={isBusy}>
                {isBusy ? <LoaderCircle className="size-4 animate-spin" /> : null}
                {isBusy
                  ? t('auto.components.settings.ManageSessionKillDialog.d3dba51b15', 'Killing…')
                  : pending.scope === 'olderHosts'
                    ? t('settings.terminal.manageSessions.stopAll', 'Stop all')
                    : t(
                        'auto.components.settings.ManageSessionKillDialog.0b0db4c68c',
                        'Kill session'
                      )}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
