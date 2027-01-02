import { useState } from 'react'
import { KeyRound } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import type {
  BrowserPasswordSavePrompt,
  BrowserPasswordSavePromptAction,
  BrowserPasswordSavePromptResponse
} from '#shared/browser/passwords/browser-passwords-types'
import {
  clearBrowserPasswordSavePrompt,
  isBrowserPasswordFillClickAllowed,
  useBrowserPasswordPageState
} from './browser-password-page-store'

function hostOf(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

/** A chip in the address field, opening Orca's offer to save or update a login that worked. */
export function BrowserPasswordSaveButton({
  browserPageId,
  isActive
}: {
  browserPageId: string
  isActive: boolean
}): React.JSX.Element | null {
  const { savePrompt, savePromptRefreshedAt } = useBrowserPasswordPageState(browserPageId)
  // Why keyed: each offer starts open with its own username, without syncing props into state.
  return isActive && savePrompt ? (
    <BrowserPasswordSavePopover
      key={savePrompt.promptId}
      browserPageId={browserPageId}
      savePrompt={savePrompt}
      savePromptRefreshedAt={savePromptRefreshedAt}
    />
  ) : null
}

function BrowserPasswordSavePopover({
  browserPageId,
  savePrompt,
  savePromptRefreshedAt
}: {
  browserPageId: string
  savePrompt: BrowserPasswordSavePrompt
  savePromptRefreshedAt: number
}): React.JSX.Element {
  const t = useTranslate()
  // Opens on arrival: the offer belongs to the login the user just finished.
  const [open, setOpen] = useState(true)
  const [username, setUsername] = useState(savePrompt.username)
  const [submitting, setSubmitting] = useState(false)

  const host = hostOf(savePrompt.origin)
  const canEditUsername = savePrompt.mode === 'save' || Boolean(savePrompt.usernameEditable)
  const resolvedUsername =
    username === savePrompt.username || savePrompt.savedUsernames?.includes(username)
      ? username
      : username.trim()
  const isUpdate =
    !canEditUsername || (savePrompt.savedUsernames?.includes(resolvedUsername) ?? false)

  const respond = async (action: BrowserPasswordSavePromptAction): Promise<void> => {
    if (submitting) {
      return
    }
    if (
      action === 'save' &&
      savePromptRefreshedAt > 0 &&
      !isBrowserPasswordFillClickAllowed(savePromptRefreshedAt)
    ) {
      return
    }
    setSubmitting(true)
    const payload: BrowserPasswordSavePromptResponse =
      action === 'save'
        ? {
            promptId: savePrompt.promptId,
            action,
            username: resolvedUsername,
            expectedMode: isUpdate ? 'update' : 'save'
          }
        : { promptId: savePrompt.promptId, action }
    const result = await window.api.browserPasswords
      .respondSavePrompt(payload)
      .catch(() => ({ ok: false as const, reason: 'failed' as const }))
    setSubmitting(false)
    if (!result.ok && result.reason === 'stale') {
      return
    }
    clearBrowserPasswordSavePrompt(browserPageId, savePrompt.promptId)
    if (!result.ok && action === 'save') {
      toast.error(t('settings.browser.passwords.form.unavailable', 'Could not save this password.'))
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={t('browser.passwords.savePrompt.open', 'Saved password offer')}
        >
          <KeyRound className="size-3.5" />
          {isUpdate
            ? t('browser.passwords.savePrompt.updateChip', 'Update password')
            : t('browser.passwords.savePrompt.saveChip', 'Save password')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        sideOffset={6}
        className="w-80"
        // Why: the offer opens by itself after a page load; typing on that page must stay there.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <form
          className="space-y-3 p-3"
          onSubmit={(event) => {
            event.preventDefault()
            // The address bar around this popover is a form too, and would navigate.
            event.stopPropagation()
            void respond('save')
          }}
        >
          <div className="space-y-1">
            <div className="text-sm font-medium text-foreground">
              {isUpdate
                ? t('browser.passwords.savePrompt.updateTitle', 'Update password?')
                : t('browser.passwords.savePrompt.saveTitle', 'Save password?')}
            </div>
            <div className="truncate text-xs text-muted-foreground">{host}</div>
          </div>
          <div className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor={`browser-password-save-${savePrompt.promptId}`}>
                {t('browser.passwords.savePrompt.username', 'Username')}
              </Label>
              <Input
                id={`browser-password-save-${savePrompt.promptId}`}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                disabled={!canEditUsername}
              />
            </div>
            <div className="space-y-1">
              <div className="text-sm leading-none font-medium text-foreground">
                {t('browser.passwords.savePrompt.password', 'Password')}
              </div>
              <div className="font-mono text-sm text-muted-foreground" aria-hidden>
                ••••••••
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {isUpdate ? (
              <span />
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={submitting}
                onClick={() => void respond('never')}
              >
                {t('browser.passwords.savePrompt.never', 'Never for this site')}
              </Button>
            )}
            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="xs"
                disabled={submitting}
                onClick={() => void respond('dismiss')}
              >
                {t('browser.passwords.savePrompt.notNow', 'Not now')}
              </Button>
              <Button type="submit" size="xs" disabled={submitting}>
                {isUpdate
                  ? t('browser.passwords.savePrompt.update', 'Update')
                  : t('browser.passwords.savePrompt.save', 'Save')}
              </Button>
            </div>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
