import { useRequiredField } from '@/components/ui/field-error'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { TriangleAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { SecretAtRestProtection } from '../../../../../../shared/secure-storage/secret-at-rest-protection'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getAccountsOpencodeSearchEntries } from '../accounts-search'
import {
  getCredentialSaveRefusal,
  getOpenCodeCredentialBadge,
  type OpenCodeCredentialStatus
} from './opencode-credential-save-state'

/** Keeps late initial reads from replacing a completed credential mutation. */
export function OpenCodeGoCredentials({ onSaved }: { onSaved: () => void }): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState('')
  const [credentialStatus, setCredentialStatus] = useState<OpenCodeCredentialStatus>('loading')
  const [protection, setProtection] = useState<SecretAtRestProtection | null>(null)
  const [osSealed, setOsSealed] = useState(false)
  const [saveRefusal, setSaveRefusal] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const draftField = useRequiredField(draft)
  const statusReadGeneration = useRef(0)
  const configured = credentialStatus === true
  const badge = getOpenCodeCredentialBadge(credentialStatus, protection, osSealed)
  useEffect(() => {
    let active = true
    const generation = statusReadGeneration.current
    void window.api.opencodeGoCredentials.getStatus().then(
      (status) => {
        if (active && generation === statusReadGeneration.current) {
          setCredentialStatus(status.apiKeyConfigured)
          setProtection(status.apiKeyProtection)
          setOsSealed(status.apiKeyOsSealed)
        }
      },
      () => {
        if (active && generation === statusReadGeneration.current) {
          setCredentialStatus('unavailable')
        }
        console.error('Failed to load OpenCode Go credential status')
      }
    )
    return () => {
      active = false
    }
  }, [])

  const updateCredential = async (clear: boolean): Promise<void> => {
    setBusy(true)
    setSaveRefusal(null)
    try {
      const status = clear
        ? await window.api.opencodeGoCredentials.clearApiKey()
        : await window.api.opencodeGoCredentials.saveApiKey(draft.trim())
      statusReadGeneration.current += 1
      setCredentialStatus(status.apiKeyConfigured)
      setProtection(status.apiKeyProtection)
      setOsSealed(status.apiKeyOsSealed)
      setDraft('')
      onSaved()
    } catch (error) {
      const refusal = getCredentialSaveRefusal(error)
      if (refusal) {
        // Keep the draft so Retry can re-attempt the same save after the keyring is fixed.
        setSaveRefusal(refusal)
      } else {
        toast.error(t('sessionHistory.settings.saveError', 'Could not save. Try again.'))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <SearchableSetting
      title={t(
        'auto.components.settings.AccountsPane.opencodeGo.apiKey.9447604f08',
        'OpenCode Go API key'
      )}
      description={t(
        'auto.components.settings.AccountsPane.opencodeGo.apiKey.description',
        'Optional override. Orca checks the key saved by /connect first, then OPENCODE_API_KEY.'
      )}
      keywords={getAccountsOpencodeSearchEntries()[2]?.keywords}
      className="space-y-2 py-3"
    >
      <div className="flex items-center gap-2">
        <Label htmlFor="opencode-go-api-key">
          {t(
            'auto.components.settings.AccountsPane.opencodeGo.apiKey.label',
            'OpenCode Go API key'
          )}
        </Label>
        <Badge variant={badge === 'saved-sealed' ? 'secondary' : 'outline'}>
          {badge === 'checking'
            ? t('auto.components.settings.AccountsPane.opencodeGo.apiKey.checking', 'Checking…')
            : badge === 'unavailable'
              ? t(
                  'auto.components.settings.AccountsPane.opencodeGo.apiKey.unavailable',
                  'Status unavailable'
                )
              : badge === 'saved-sealed'
                ? t(
                    'auto.components.settings.AccountsPane.opencodeGo.apiKey.savedSealed',
                    'Saved · OS keychain sealed'
                  )
                : badge === 'saved-plaintext'
                  ? t(
                      'auto.components.settings.AccountsPane.opencodeGo.apiKey.savedPlaintext',
                      'Saved · unencrypted'
                    )
                  : badge === 'saved-not-os-sealed'
                    ? t(
                        'auto.components.settings.AccountsPane.opencodeGo.apiKey.savedNotOsSealed',
                        'Saved · not OS-sealed'
                      )
                    : t('auto.components.settings.AccountsPane.23afe8f226', 'Not saved')}
        </Badge>
      </div>
      <div className="flex gap-2">
        <Input
          id="opencode-go-api-key"
          type="password"
          {...draftField.props}
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t(
            'auto.components.settings.AccountsPane.opencodeGo.apiKey.placeholder',
            'Leave blank to use the key saved by /connect or OPENCODE_API_KEY'
          )}
          spellCheck={false}
          className="flex-1"
        />
        <Button
          size="xs"
          disabled={busy}
          onClick={() => {
            if (draftField.validate()) {
              void updateCredential(false)
            }
          }}
        >
          {configured
            ? t('auto.components.settings.AccountsPane.f38b9cc4bd', 'Replace')
            : t('auto.components.settings.AccountsPane.590a3130f9', 'Save')}
        </Button>
        {configured && (
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => void updateCredential(true)}
          >
            {t('auto.components.settings.AccountsPane.b398b834c9', 'Clear')}
          </Button>
        )}
      </div>
      {draftField.hint}
      {saveRefusal ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-status-warning-text"
        >
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="text-xs leading-snug">{saveRefusal}</p>
            <div className="flex gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !draft.trim()}
                onClick={() => void updateCredential(false)}
              >
                {t('auto.components.settings.AccountsPane.opencodeGo.apiKey.retry', 'Retry')}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => setSaveRefusal(null)}
              >
                {t('auto.components.settings.AccountsPane.opencodeGo.apiKey.cancel', 'Cancel')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.AccountsPane.opencodeGo.apiKey.help',
          'Show OpenCode Go usage in the status bar. Only legacy OpenCode Black accounts need a session cookie.'
        )}
      </p>
    </SearchableSetting>
  )
}
