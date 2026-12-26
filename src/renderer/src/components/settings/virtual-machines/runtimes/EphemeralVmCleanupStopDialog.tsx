import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { EphemeralVmRuntimeRecord } from '../../../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'

type EphemeralVmCleanupStopDialogProps = {
  runtime: EphemeralVmRuntimeRecord | null
  isStopping: boolean
  onCancel: () => void
  onConfirm: () => void
}

export function EphemeralVmCleanupStopDialog({
  runtime,
  isStopping,
  onCancel,
  onConfirm
}: EphemeralVmCleanupStopDialogProps): React.JSX.Element {
  const t = useTranslate()
  // Keeps the name in place while the closed dialog fades out.
  const [lastRuntime, setLastRuntime] = useState(runtime)
  if (runtime !== null && runtime !== lastRuntime) {
    setLastRuntime(runtime)
  }
  const shownRuntime = runtime ?? lastRuntime
  return (
    <Dialog
      open={runtime !== null}
      onOpenChange={(open) => {
        if (!open && !isStopping) {
          onCancel()
        }
      }}
    >
      <DialogContent size="confirm" scrollable showCloseButton busy={isStopping}>
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            {t(
              'auto.components.settings.EphemeralVmCleanupStopDialog.title',
              'Stop cleaning up {{name}}?',
              { name: shownRuntime?.workspaceName || shownRuntime?.recipeId || '' }
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.EphemeralVmCleanupStopDialog.description',
              'The VM may keep running and incur charges. You can retry later.'
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={isStopping}>
            {t('auto.components.settings.EphemeralVmCleanupStopDialog.cancel', 'Keep cleaning')}
          </Button>
          <Button size="sm" onClick={onConfirm} disabled={isStopping}>
            {isStopping ? <Loader2 className="animate-spin" /> : null}
            {isStopping
              ? t('auto.components.settings.EphemeralVmCleanupStopDialog.stopping', 'Stopping…')
              : t('auto.components.settings.EphemeralVmCleanupStopDialog.confirm', 'Stop cleanup')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
