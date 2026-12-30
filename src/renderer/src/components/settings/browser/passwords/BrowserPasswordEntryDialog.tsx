import { useFieldError } from '@/components/ui/field-error'
import { useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { Eye, EyeOff, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import type {
  BrowserPasswordEntryEditResult,
  BrowserPasswordEntryInput
} from '../../../../../../shared/browser/passwords/browser-passwords-types'

/** Editing starts from what the user unlocked with Touch ID; adding starts empty. */
export type BrowserPasswordEntryFormStart =
  | { mode: 'add' }
  | {
      mode: 'edit'
      entryId: string
      site: string
      username: string
      password: string
      note: string
    }

function failureText(
  reason: Exclude<BrowserPasswordEntryEditResult, { ok: true }>['reason']
): string {
  switch (reason) {
    case 'invalid-site':
      return translate(
        'settings.browser.passwords.form.invalidSite',
        'Enter a website address, like example.com.'
      )
    case 'invalid-password':
      return translate('settings.browser.passwords.form.invalidPassword', 'Enter a password.')
    case 'duplicate':
      return translate(
        'settings.browser.passwords.form.duplicate',
        'A password for this username is already saved for this site.'
      )
    case 'unavailable':
      return translate(
        'settings.browser.passwords.form.unavailable',
        'Could not save this password.'
      )
  }
}

export function BrowserPasswordEntryDialog({
  browserProfileId,
  start,
  onDone,
  onSaved
}: {
  browserProfileId: string
  start: BrowserPasswordEntryFormStart | null
  onDone: () => void
  onSaved: () => void
}): React.JSX.Element {
  const [isDirty, setIsDirty] = useState(false)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => isDirty)
  const finish = (): void => {
    setIsDirty(false)
    onDone()
  }

  return (
    <Dialog open={start !== null} onOpenChange={(open) => !open && finish()}>
      <DialogContent
        surface="security"
        className="sm:max-w-md"
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        {start ? (
          <BrowserPasswordEntryForm
            key={start.mode === 'edit' ? start.entryId : 'add'}
            browserProfileId={browserProfileId}
            start={start}
            onDone={finish}
            onSaved={onSaved}
            onDirtyChange={setIsDirty}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function BrowserPasswordEntryForm({
  browserProfileId,
  start,
  onDone,
  onSaved,
  onDirtyChange
}: {
  browserProfileId: string
  start: BrowserPasswordEntryFormStart
  onDone: () => void
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [draft, setDraft] = useState<BrowserPasswordEntryInput>(
    start.mode === 'edit'
      ? { site: start.site, username: start.username, password: start.password, note: start.note }
      : { site: '', username: '', password: '', note: '' }
  )
  const [showPassword, setShowPassword] = useState(false)
  const startsWithNote = start.mode === 'edit' && start.note !== ''
  const [showNote, setShowNote] = useState(startsWithNote)
  const [error, setError] = useState<Parameters<typeof failureText>[0] | null>(null)
  const [attempted, setAttempted] = useState(false)
  const siteError = useFieldError(
    ((attempted && start.mode === 'add' && !draft.site.trim()) || error === 'invalid-site') &&
      failureText('invalid-site')
  )
  const passwordError = useFieldError(
    ((attempted && !draft.password) || error === 'invalid-password') &&
      failureText('invalid-password')
  )
  const usernameError = useFieldError(error === 'duplicate' && failureText('duplicate'))
  const [saving, setSaving] = useState(false)
  const set = (field: keyof BrowserPasswordEntryInput) => (value: string) => {
    const next = { ...draft, [field]: value }
    setError(null)
    setDraft(next)
    onDirtyChange(
      start.mode === 'edit'
        ? next.site !== start.site ||
            next.username !== start.username ||
            next.password !== start.password ||
            next.note !== start.note
        : Object.values(next).some((entry) => entry !== '')
    )
  }
  const canSave = !saving && draft.password !== '' && (start.mode === 'edit' || !!draft.site.trim())

  const save = async (): Promise<void> => {
    setSaving(true)
    const api = window.api.browserPasswords
    const result =
      start.mode === 'edit'
        ? await api.updateEntry({
            browserProfileId,
            entryId: start.entryId,
            username: draft.username,
            password: draft.password,
            note: draft.note
          })
        : await api.addEntry({ browserProfileId, ...draft })
    if (result.ok) {
      onSaved()
    }
    if (!mountedRef.current) {
      return
    }
    setSaving(false)
    if (result.ok) {
      onDone()
    } else {
      setError(result.reason)
    }
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        setAttempted(true)
        if (canSave) {
          void save()
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {start.mode === 'edit'
            ? t('settings.browser.passwords.form.editTitle', 'Edit password')
            : t('settings.browser.passwords.form.addTitle', 'Add password')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'settings.browser.passwords.form.description',
            'Orca fills it when you pick it under a sign-in field on this site.'
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="browser-password-site">
            {t('settings.browser.passwords.form.site', 'Site')}
          </Label>
          <Input
            id="browser-password-site"
            {...siteError.props}
            value={draft.site}
            placeholder={t('settings.browser.passwords.form.sitePlaceholder', 'example.com')}
            disabled={start.mode === 'edit'}
            autoFocus={start.mode === 'add'}
            onChange={(event) => set('site')(event.target.value)}
          />
          {siteError.hint}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="browser-password-username">
            {t('settings.browser.passwords.form.username', 'Username')}
          </Label>
          <Input
            id="browser-password-username"
            {...usernameError.props}
            value={draft.username}
            placeholder={t(
              'settings.browser.passwords.form.usernamePlaceholder',
              'Email or username'
            )}
            autoComplete="off"
            onChange={(event) => set('username')(event.target.value)}
          />
          {usernameError.hint}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="browser-password-password">
            {t('settings.browser.passwords.form.password', 'Password')}
          </Label>
          <div className="flex items-center gap-2">
            <Input
              id="browser-password-password"
              type={showPassword ? 'text' : 'password'}
              {...passwordError.props}
              value={draft.password}
              autoComplete="new-password"
              onChange={(event) => set('password')(event.target.value)}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => setShowPassword((shown) => !shown)}
              aria-label={
                showPassword
                  ? t('settings.browser.passwords.hide', 'Hide password')
                  : t('settings.browser.passwords.show', 'Show password')
              }
            >
              {showPassword ? <EyeOff /> : <Eye />}
            </Button>
          </div>
          {passwordError.hint}
          <p className="text-2xs text-muted-foreground">
            {t(
              'settings.browser.passwords.form.currentHint',
              'Save the password you use on this site today.'
            )}
          </p>
        </div>
        {showNote ? (
          <div className="space-y-1.5">
            <Label htmlFor="browser-password-note">
              {t('settings.browser.passwords.form.note', 'Note')}
            </Label>
            <Textarea
              id="browser-password-note"
              value={draft.note}
              autoFocus={!startsWithNote}
              onChange={(event) => set('note')(event.target.value)}
            />
          </div>
        ) : (
          <Button type="button" variant="ghost" size="xs" onClick={() => setShowNote(true)}>
            <Plus />
            {t('settings.browser.passwords.form.addNote', 'Add a note')}
          </Button>
        )}
        {error === 'unavailable' ? (
          <p className="text-xs text-destructive">{failureText(error)}</p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" size="sm" onClick={() => onDone()}>
          {t('settings.browser.passwords.form.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {t('settings.browser.passwords.form.save', 'Save')}
        </Button>
      </DialogFooter>
    </form>
  )
}
