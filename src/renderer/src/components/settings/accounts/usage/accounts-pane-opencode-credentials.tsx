import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { Zap } from 'lucide-react'
import { ProviderSection } from '../ProviderSection'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { SearchableSetting } from '../../section-layout/SearchableSetting'

type CredentialStatus = boolean | 'loading' | 'unavailable'

/** Keeps late initial reads from replacing a completed credential mutation. */
export function OpenCodeGoCredentials({
  onSaved,
  remote,
  children
}: {
  onSaved: () => void
  remote: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState('')
  const [credentialStatus, setCredentialStatus] = useState<CredentialStatus>('loading')
  const [busy, setBusy] = useState(false)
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

  const summary =
    credentialStatus === 'loading'
      ? t('accounts.loading', 'Loading…')
      : credentialStatus === 'unavailable'
        ? t('accounts.statusUnavailable', 'Status unavailable')
        : configured
          ? t('accounts.keySaved', 'Key saved')
          : t('accounts.noOverride', 'No key override')
  const status = remote
    ? t('accounts.localKey', '{{status}} · This device', { status: summary })
    : summary
  return (
    <ProviderSection
      id="accounts-opencode-go"
      title={t('auto.components.settings.AccountsPane.4ac10b4d08', 'OpenCode Go')}
      icon={<Zap className="size-4" />}
      status={status}
      error={credentialStatus === 'unavailable' ? status : null}
    >
      <SearchableSetting
        title={t(
          'auto.components.settings.AccountsPane.opencodeGo.apiKey.9447604f08',
          'OpenCode Go API key'
        )}
        description={t(
          'auto.components.settings.AccountsPane.opencodeGo.apiKey.description',
          'Optional override. Orca otherwise uses the key OpenCode saved when you ran /connect, then OPENCODE_API_KEY.'
        )}
        keywords={['opencode', 'go', 'api', 'key', 'connect', 'rate limit', 'status bar']}
        className="space-y-2 py-3"
      >
        <div className="flex items-center gap-2">
          <Label htmlFor="opencode-go-api-key">
            {t(
              'auto.components.settings.AccountsPane.opencodeGo.apiKey.label',
              'OpenCode Go API key'
            )}
          </Label>
          <span className="text-xs text-muted-foreground">{status}</span>
        </div>
        <div className="flex items-center gap-2">
          <Input
            id="opencode-go-api-key"
            type="password"
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t('accounts.go.keyPlaceholder', 'API key')}
            spellCheck={false}
            className="flex-1"
          />
          <Button
            size="xs"
            disabled={busy || !draft.trim()}
            onClick={() => void updateCredential(false)}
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
        <p className="text-xs text-muted-foreground">
          {t('accounts.go.usageHelp', 'Uses the /connect key or OPENCODE_API_KEY by default.')}
        </p>
      </SearchableSetting>
      {children}
    </ProviderSection>
  )
}
