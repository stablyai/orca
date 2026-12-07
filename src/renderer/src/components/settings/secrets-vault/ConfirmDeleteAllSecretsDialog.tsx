import { useState } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

type ConfirmDeleteAllSecretsDialogProps = {
  open: boolean
  scopeLabel: string
  secretCount: number
  envCount: number
  onOpenChange: (open: boolean) => void
  onConfirm: () => Promise<void>
}

export function ConfirmDeleteAllSecretsDialog({
  open,
  scopeLabel,
  secretCount,
  envCount,
  onOpenChange,
  onConfirm
}: ConfirmDeleteAllSecretsDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)

  const handleOpenChange = (next: boolean): void => {
    if (busy) {
      return
    }
    if (!next) {
      setTyped('')
    }
    onOpenChange(next)
  }

  const submit = async (): Promise<void> => {
    if (typed.trim() !== 'DELETE' || busy) {
      return
    }
    setBusy(true)
    try {
      await onConfirm()
      setTyped('')
      onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent surface="security" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-4" />
            {t('settings.secretsVault.deleteAllTitle', 'Delete all items in {{scope}}?', {
              scope: scopeLabel
            })}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.secretsVault.deleteAllBody',
              'This permanently removes {{secrets}} sealed secret(s) and {{env}} plain env var(s) from {{scope}}. This action cannot be undone.',
              { secrets: secretCount, env: envCount, scope: scopeLabel }
            )}
          </p>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              {t('settings.secretsVault.typeDeletePrompt', 'Type DELETE to confirm')}
            </label>
            <Input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="DELETE"
              disabled={busy}
              className="font-mono"
            />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => handleOpenChange(false)}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={busy || typed.trim() !== 'DELETE'}
              onClick={() => void submit()}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.secretsVault.deleteAllConfirm', 'Delete all')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
