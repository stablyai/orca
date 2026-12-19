import { useState } from 'react'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { getManagedOrcadApi } from '../../../../runtime/hosts/installation/managed-orcad-api-availability'

/** Offer migration of changes made by an older build or retain the managed server’s version. */
export function hasSshHostSourceChanged(target: SshTarget): boolean {
  return Boolean(getManagedOrcadApi() && target.orcadFence?.sourceChangedAt)
}

export function SshHostKeepServerVersionDialog({
  target,
  open,
  onOpenChange,
  onChanged
}: {
  target: SshTarget
  open: boolean
  onOpenChange: (open: boolean) => void
  onChanged: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const api = getManagedOrcadApi()
  const mountedRef = useMountedRef()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const setKeeping = (next: boolean): void => {
    setError(null)
    onOpenChange(next)
  }
  if (!api || !target.orcadFence?.sourceChangedAt) {
    return null
  }
  const keepServerVersion = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await api.keepServerVersion({ sshTargetId: target.id })
      if (mountedRef.current) {
        setKeeping(false)
      }
      onChanged()
    } catch (cause) {
      if (mountedRef.current) {
        setError(readIpcErrorDetail(cause) ?? String(cause))
      }
    } finally {
      if (mountedRef.current) {
        setBusy(false)
      }
    }
  }
  return (
    <Dialog open={open} onOpenChange={(open) => !open && !busy && setKeeping(false)}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.keepServer.title', 'Keep the server’s version')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.keepServer.description',
              'This host keeps using its Quibo server as it is. What the older version of Quibo added or changed here is not moved; it stays only in this computer’s saved settings until they are cleaned up.'
            )}
          </DialogDescription>
        </DialogHeader>
        {error ? <p className="text-sm text-destructive wrap-anywhere">{error}</p> : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => setKeeping(false)} disabled={busy}>
            {t('auto.components.settings.keepServer.cancel', 'Cancel')}
          </Button>
          <Button onClick={() => void keepServerVersion()} disabled={busy}>
            {t('auto.components.settings.keepServer.confirm', 'Keep server version')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
