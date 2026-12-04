import { useId, useState, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { stripElectronIpcErrorPrefix } from '../../ssh/targets/ssh-user-facing-error'

export function RuntimeServerRenameDialog({
  name,
  onSave,
  onClose,
  triggerRef
}: {
  name: string
  onSave: (name: string) => Promise<void>
  onClose: () => void
  triggerRef: RefObject<HTMLButtonElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const [draft, setDraft] = useState(name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trimmed = draft.trim()
  const canSave = !saving && trimmed !== '' && trimmed !== name

  async function save(): Promise<void> {
    if (!canSave) {
      return
    }
    setSaving(true)
    try {
      await onSave(trimmed)
      onClose()
    } catch (cause) {
      setSaving(false)
      setError(
        cause instanceof Error
          ? stripElectronIpcErrorPrefix(cause.message)
          : t('auto.components.settings.serverList.renameFailed', 'Couldn’t rename this server.')
      )
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent
        size="form"
        busy={saving}
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          if (triggerRef.current?.isConnected) {
            event.preventDefault()
            triggerRef.current.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.serverList.renameTitle', 'Rename server')}
          </DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor={inputId}>
              {t('auto.components.settings.managedServers.deploy.name', 'Server name')}
            </Label>
            <Input
              id={inputId}
              value={draft}
              disabled={saving}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${inputId}-error` : undefined}
              onChange={(event) => {
                setDraft(event.target.value)
                setError(null)
              }}
            />
          </div>
          {error ? <DialogError id={`${inputId}-error`}>{error}</DialogError> : null}
          <DialogFooter>
            <DialogCancel />
            <Button type="submit" size="sm" disabled={!canSave}>
              {t('auto.components.sidebar.HostRenameDialog.6f7a8b9c0d', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
