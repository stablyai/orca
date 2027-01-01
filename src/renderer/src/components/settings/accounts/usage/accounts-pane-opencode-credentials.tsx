import { useRequiredField } from '@/components/ui/field-error'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getAccountsOpencodeSearchEntries } from '../accounts-search'

type CredentialStatus = boolean | 'loading' | 'unavailable'

/** Keeps late initial reads from replacing a completed credential mutation. */
export function OpenCodeGoCredentials({ onSaved }: { onSaved: () => void }): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState('')
  const [credentialStatus, setCredentialStatus] = useState<CredentialStatus>('loading')
  const [busy, setBusy] = useState(false)
  const draftField = useRequiredField(draft)
  const statusReadGeneration = useRef(0)
  const configured = credentialStatus === true
  useEffect(() => {
    let active = true
    const generation = statusReadGeneration.current
    void window.api.opencodeGoCredentials.getStatus().then(
      (status) => {
        if (active && generation === statusReadGeneration.current) {
          setCredentialStatus(status.apiKeyConfigured)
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
    try {
      const status = clear
        ? await window.api.opencodeGoCredentials.clearApiKey()
        : await window.api.opencodeGoCredentials.saveApiKey(draft.trim())
      statusReadGeneration.current += 1
      setCredentialStatus(status.apiKeyConfigured)
      setDraft('')
      onSaved()
    } catch {
      toast.error(t('sessionHistory.settings.saveError', 'Could not save. Try again.'))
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
        <Badge variant={configured ? 'secondary' : 'outline'}>
          {credentialStatus === 'loading'
            ? t('auto.components.settings.AccountsPane.opencodeGo.apiKey.checking', 'Checking…')
            : credentialStatus === 'unavailable'
              ? t(
                  'auto.components.settings.AccountsPane.opencodeGo.apiKey.unavailable',
                  'Status unavailable'
                )
              : configured
                ? t('auto.components.settings.AccountsPane.73ea15f24b', 'Saved')
                : t('auto.components.settings.AccountsPane.23afe8f226', 'Not saved')}
        </Badge>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (draftField.validate()) {
            void updateCredential(false)
          }
        }}
      >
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
          autoComplete="off"
          className="flex-1"
        />
        <Button type="submit" size="xs" disabled={busy}>
          {configured
            ? t('auto.components.settings.AccountsPane.f38b9cc4bd', 'Replace')
            : t('auto.components.settings.AccountsPane.590a3130f9', 'Save')}
        </Button>
        {configured && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => void updateCredential(true)}
          >
            {t('auto.components.settings.AccountsPane.b398b834c9', 'Clear')}
          </Button>
        )}
      </form>
      {draftField.hint}
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.AccountsPane.opencodeGo.apiKey.help',
          'Show OpenCode Go usage in the status bar. Only legacy OpenCode Black accounts need a session cookie.'
        )}
      </p>
    </SearchableSetting>
  )
}
