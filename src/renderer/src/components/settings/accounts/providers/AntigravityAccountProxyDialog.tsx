import React, { useId, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { AntigravityAccountSummary } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  ANTIGRAVITY_PROXY_BYPASS_MAX_LENGTH,
  ANTIGRAVITY_PROXY_URL_MAX_LENGTH,
  normalizeAntigravityProxyBypassRules,
  normalizeAntigravityProxyUrl
} from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-proxy'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'

const PROXY_URL_PLACEHOLDER = 'socks5h://user:pass@1.2.3.4:1080'
const PROXY_BYPASS_PLACEHOLDER = '.corp.local;10.0.0.0/8'

type AntigravityAccountProxyDialogProps = {
  account: AntigravityAccountSummary | null
  saving: boolean
  onClose: () => void
  onSave: (
    account: AntigravityAccountSummary,
    proxyUrl: string | null,
    proxyBypassRules: string | null
  ) => Promise<void>
}

export function AntigravityAccountProxyDialog({
  account,
  saving,
  onClose,
  onSave
}: AntigravityAccountProxyDialogProps): React.JSX.Element {
  const t = useTranslate()
  const urlInputId = useId()
  const bypassInputId = useId()
  const targetKey = account ? `${account.id}:${account.updatedAt}` : null
  // Secret hygiene: never pre-fill plaintext proxy URLs; users enter a replacement URL or clear it.
  const [proxyUrl, setProxyUrl] = useState('')
  const [bypassRules, setBypassRules] = useState(account?.proxyBypassRules ?? '')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [bypassError, setBypassError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [seededKey, setSeededKey] = useState<string | null>(targetKey)

  if (seededKey !== targetKey) {
    setSeededKey(targetKey)
    setProxyUrl('')
    setBypassRules(account?.proxyBypassRules ?? '')
    setUrlError(null)
    setBypassError(null)
    setSubmitError(null)
  }

  const fallbackLabel = t('accounts.antigravity.saved', 'Saved Google account')
  const accountLabel = account ? getOptionalEmailAccountPrimaryLabel(account, fallbackLabel) : ''
  const hasExistingProxy = Boolean(account?.proxyDisplay || account?.proxyInvalid)

  const handleSave = async (): Promise<void> => {
    if (!account || saving) {
      return
    }
    setSubmitError(null)
    const normalizedUrl = normalizeAntigravityProxyUrl(proxyUrl)
    if (!normalizedUrl.ok) {
      setUrlError(normalizedUrl.message)
      return
    }
    if (!normalizedUrl.value) {
      setUrlError(
        t(
          'accounts.antigravity.proxy.enterUrlOrClear',
          'Enter a proxy URL, or choose Clear proxy to remove the dedicated proxy.'
        )
      )
      return
    }
    const normalizedBypass = normalizeAntigravityProxyBypassRules(bypassRules)
    if (!normalizedBypass.ok) {
      setBypassError(normalizedBypass.message)
      return
    }
    try {
      await onSave(account, normalizedUrl.value, normalizedBypass.value || null)
      onClose()
    } catch (error) {
      setSubmitError(
        error instanceof Error
          ? error.message
          : t('accounts.antigravity.proxy.saveFailed', 'Could not save the account proxy.')
      )
    }
  }

  const handleClear = async (): Promise<void> => {
    if (!account || saving) {
      return
    }
    setSubmitError(null)
    try {
      await onSave(account, null, null)
      onClose()
    } catch (error) {
      setSubmitError(
        error instanceof Error
          ? error.message
          : t('accounts.antigravity.proxy.clearFailed', 'Could not clear the account proxy.')
      )
    }
  }

  return (
    <Dialog open={account !== null} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('accounts.antigravity.proxy.title', 'Account proxy')}</DialogTitle>
          <DialogDescription>
            {t('accounts.antigravity.proxy.description', 'Dedicated proxy for {{account}}.', {
              account: accountLabel
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {account?.proxyInvalid ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              {t(
                'accounts.antigravity.proxy.invalidStored',
                'The stored proxy for this account is invalid. Launches fail closed until you save a valid proxy URL or clear it.'
              )}
            </div>
          ) : account?.proxyDisplay ? (
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
              <div className="text-muted-foreground">
                {t('accounts.antigravity.proxy.currentLabel', 'Current proxy')}
              </div>
              <div
                className="mt-0.5 truncate font-mono text-foreground"
                title={account.proxyDisplay}
              >
                {account.proxyDisplay}
              </div>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor={urlInputId}>
              {hasExistingProxy
                ? t('accounts.antigravity.proxy.newUrlLabel', 'New proxy URL')
                : t('accounts.antigravity.proxy.urlLabel', 'Proxy URL')}
            </Label>
            <Input
              id={urlInputId}
              autoFocus
              type="text"
              autoComplete="off"
              spellCheck={false}
              variant="code"
              maxLength={ANTIGRAVITY_PROXY_URL_MAX_LENGTH}
              placeholder={PROXY_URL_PLACEHOLDER}
              aria-invalid={urlError !== null}
              value={proxyUrl}
              disabled={saving}
              onChange={(event) => {
                setProxyUrl(event.target.value)
                setUrlError(null)
                setSubmitError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void handleSave()
                }
              }}
            />
            {urlError ? (
              <p role="alert" className="text-xs text-destructive">
                {urlError}
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={bypassInputId}>
              {t('accounts.antigravity.proxy.bypassLabel', 'Bypass rules (optional)')}
            </Label>
            <Input
              id={bypassInputId}
              type="text"
              autoComplete="off"
              spellCheck={false}
              variant="code"
              maxLength={ANTIGRAVITY_PROXY_BYPASS_MAX_LENGTH}
              placeholder={PROXY_BYPASS_PLACEHOLDER}
              aria-invalid={bypassError !== null}
              value={bypassRules}
              disabled={saving}
              onChange={(event) => {
                setBypassRules(event.target.value)
                setBypassError(null)
                setSubmitError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void handleSave()
                }
              }}
            />
            {bypassError ? (
              <p role="alert" className="text-xs text-destructive">
                {bypassError}
              </p>
            ) : null}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(
              'accounts.antigravity.proxy.help',
              'Strict fail-closed: this account never falls back to global, system, or direct network. Loopback (localhost, 127.0.0.1, ::1) is always bypassed. Running agy terminals apply changes after restart.'
            )}
          </p>
          {submitError ? (
            <p role="alert" className="text-xs text-destructive">
              {submitError}
            </p>
          ) : null}
        </div>
        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            disabled={saving || !hasExistingProxy}
            onClick={() => void handleClear()}
          >
            {t('accounts.antigravity.proxy.clear', 'Clear proxy')}
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
              {t('accounts.antigravity.proxy.cancel', 'Cancel')}
            </Button>
            <Button type="button" disabled={saving} onClick={() => void handleSave()}>
              {t('accounts.antigravity.proxy.save', 'Save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
