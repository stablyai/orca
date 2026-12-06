import React, { useState } from 'react'
import { MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'

export type AccountRenameDialogTarget = {
  /** Stable identity for one open dialog session so unrelated parent rerenders keep the draft. */
  key: string
  /** Fallback label shown when the display name is cleared (usually the sign-in email). */
  fallbackLabel: string
  displayName: string | null
}

type AccountRenameDialogProps = {
  target: AccountRenameDialogTarget | null
  onClose: () => void
  onSave: (displayName: string) => void
}

export function AccountRenameDialog({
  target,
  onClose,
  onSave
}: AccountRenameDialogProps): React.JSX.Element {
  const t = useTranslate()
  const targetKey = target?.key ?? null
  const [value, setValue] = useState(target?.displayName ?? '')
  // Seed by dialog-open/account key so a canceled draft cannot reappear while background rerenders keep an active draft.
  const [seededKey, setSeededKey] = useState<string | null>(targetKey)
  if (seededKey !== targetKey) {
    setSeededKey(targetKey)
    setValue(target?.displayName ?? '')
  }

  const save = (displayName: string): void => {
    if (!target) {
      return
    }
    onClose()
    onSave(displayName)
  }

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('accounts.rename.title', 'Rename account')}</DialogTitle>
          <DialogDescription>
            {t(
              'accounts.rename.description',
              'Only the name Orca shows changes. Leave it blank to show {{email}}.',
              { email: target?.fallbackLabel ?? '' }
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="account-rename-input">{t('accounts.rename.label', 'Display name')}</Label>
          <Input
            id="account-rename-input"
            autoFocus
            value={value}
            maxLength={MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH}
            placeholder={target?.fallbackLabel}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              // An IME's Enter commits a candidate; it must not save a half-typed name.
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                save(value)
              }
            }}
          />
        </div>
        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            disabled={!target?.displayName}
            onClick={() => save('')}
          >
            {t('accounts.rename.reset', 'Reset to default')}
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('accounts.rename.cancel', 'Cancel')}
            </Button>
            <Button type="button" onClick={() => save(value)}>
              {t('accounts.rename.save', 'Save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
