import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import {
  createBrowserPasswordSaveDraft,
  isSameBrowserPasswordSaveTarget,
  resolveBrowserPasswordSaveDraftUsername,
  resolveBrowserPasswordSaveTarget,
  type BrowserPasswordSaveDraft,
  type BrowserPasswordSavePromptTarget
} from '#shared/browser/passwords/browser-password-save-target'
import type {
  BrowserPasswordSavePrompt,
  BrowserPasswordSavePromptAction,
  BrowserPasswordSavePromptResponse
} from '#shared/browser/passwords/browser-passwords-types'
import {
  clearBrowserPasswordSavePrompt,
  FILL_CLICK_GUARD_MS,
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
  const { savePrompt } = useBrowserPasswordPageState(browserPageId)
  // Why keyed: each offer starts open with its own username, without syncing props into state.
  return isActive && savePrompt ? (
    <BrowserPasswordSavePopover
      key={savePrompt.promptId}
      browserPageId={browserPageId}
      savePrompt={savePrompt}
    />
  ) : null
}

function BrowserPasswordSavePopover({
  browserPageId,
  savePrompt
}: {
  browserPageId: string
  savePrompt: BrowserPasswordSavePrompt
}): React.JSX.Element {
  const t = useTranslate()
  // Opens on arrival: the offer belongs to the login the user just finished.
  const [open, setOpen] = useState(true)
  const [draft, setDraft] = useState<BrowserPasswordSaveDraft>(() =>
    createBrowserPasswordSaveDraft(savePrompt)
  )
  const [submitting, setSubmitting] = useState(false)
  const [refreshGuardActive, setRefreshGuardActive] = useState(false)
  const [targetSwappedNotice, setTargetSwappedNotice] = useState(false)

  const host = hostOf(savePrompt.origin)
  const canEditUsername = savePrompt.mode === 'save' || Boolean(savePrompt.usernameEditable)
  const target = resolveBrowserPasswordSaveTarget(savePrompt, draft)
  const isUpdate = target.mode === 'update'

  const refreshGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastTargetRef = useRef<BrowserPasswordSavePromptTarget>(target)
  const lastUpdateEntryIdRef = useRef<string | null>(target.entryId)

  useLayoutEffect(() => {
    const prev = lastTargetRef.current
    const next = resolveBrowserPasswordSaveTarget(savePrompt, draft)
    lastTargetRef.current = next
    if (isSameBrowserPasswordSaveTarget(prev, next)) {
      return
    }
    const swappedUpdateEntry =
      next.mode === 'update' &&
      lastUpdateEntryIdRef.current !== null &&
      next.entryId !== lastUpdateEntryIdRef.current
    if (next.mode === 'update') {
      lastUpdateEntryIdRef.current = next.entryId
    }
    setTargetSwappedNotice(swappedUpdateEntry)
    setRefreshGuardActive(true)
    if (refreshGuardTimerRef.current !== null) {
      clearTimeout(refreshGuardTimerRef.current)
    }
    refreshGuardTimerRef.current = setTimeout(() => {
      refreshGuardTimerRef.current = null
      setRefreshGuardActive(false)
    }, FILL_CLICK_GUARD_MS)
  }, [savePrompt, draft])

  useEffect(() => {
    return () => {
      if (refreshGuardTimerRef.current !== null) {
        clearTimeout(refreshGuardTimerRef.current)
        refreshGuardTimerRef.current = null
      }
    }
  }, [])

  const handleUsernameChange = (nextValue: string): void => {
    const nextDraft: BrowserPasswordSaveDraft = {
      value: nextValue,
      resolvedUsername: resolveBrowserPasswordSaveDraftUsername(nextValue, savePrompt)
    }
    const nextTarget = resolveBrowserPasswordSaveTarget(savePrompt, nextDraft)
    setDraft(nextDraft)
    lastTargetRef.current = nextTarget
    lastUpdateEntryIdRef.current = nextTarget.entryId
    setTargetSwappedNotice(false)
    if (refreshGuardTimerRef.current !== null) {
      clearTimeout(refreshGuardTimerRef.current)
      refreshGuardTimerRef.current = null
    }
    setRefreshGuardActive(false)
  }

  const respond = async (action: BrowserPasswordSavePromptAction): Promise<void> => {
    if (submitting || (action === 'save' && refreshGuardActive)) {
      return
    }
    setSubmitting(true)
    const payload: BrowserPasswordSavePromptResponse =
      action === 'save'
        ? target.mode === 'update'
          ? {
              promptId: savePrompt.promptId,
              action,
              username: target.username,
              expectedMode: 'update',
              expectedEntryId: target.entryId
            }
          : {
              promptId: savePrompt.promptId,
              action,
              username: target.username,
              expectedMode: 'save',
              expectedEntryId: null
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
                value={draft.value}
                onChange={(event) => handleUsernameChange(event.target.value)}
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
          {targetSwappedNotice && (
            <div
              role="status"
              className="rounded-md border border-status-warning-border bg-status-warning-background px-2 py-1.5 text-xs text-status-warning-text"
            >
              {t(
                'browser.passwords.savePrompt.targetChanged',
                'Saved logins for this site changed. Confirm to update this entry.'
              )}
            </div>
          )}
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
              <Button type="submit" size="xs" disabled={submitting || refreshGuardActive}>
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
