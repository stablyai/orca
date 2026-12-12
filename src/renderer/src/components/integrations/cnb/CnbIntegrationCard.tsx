import { useEffect, useId, useState } from 'react'
import { Boxes } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  IntegrationCardShell,
  IntegrationCardDetails
} from '../presentation/integration-card-shell'
import type { CnbReviewConfiguration } from '../../../../../shared/source-control/hosted-review/cnb-review-configuration'
import { useTranslate } from '@/i18n/use-translate'

export function CnbIntegrationCard() {
  const t = useTranslate()
  const [revision, refresh] = useState(0)
  const [read, setRead] = useState<{ data?: CnbReviewConfiguration; error?: boolean }>({})
  useEffect(() => {
    let active = true
    void window.api.cnbReview!.configuration().then(
      (data) => {
        if (active) {
          setRead({ data })
        }
      },
      () => {
        if (active) {
          setRead({ error: true })
        }
      }
    )
    return () => {
      active = false
    }
  }, [revision])
  const { data, error } = read
  const connected = !!data?.hasToken
  const loading = t('cnbReview.settings.loading', 'Loading CNB…')
  const unavailable = t('cnbReview.settings.unavailable', 'CNB settings unavailable')
  const status = !data
    ? error
      ? unavailable
      : loading
    : connected
      ? t('cnbReview.settings.tokenConfigured', 'Token configured')
      : t('cnbReview.settings.publicAccess', 'Public reads only')
  const editor = data ? (
    <CnbReviewEditor
      protectedStore={!!data.protected}
      hasToken={!!data.hasToken}
      revision={revision}
      onSaved={() => refresh((n) => n + 1)}
    />
  ) : (
    <p role="status" className="text-sm text-muted-foreground">
      {error ? unavailable : loading}
    </p>
  )
  return (
    <IntegrationCardShell
      name="CNB"
      icon={<Boxes className="size-5" />}
      description={t(
        'cnbReview.settings.reviewProvider',
        'Pull requests, checks, and review status for CNB repositories.'
      )}
      statusLabel={status}
      statusTone={connected ? 'connected' : 'neutral'}
      checking={!data && !error}
    >
      <IntegrationCardDetails>{editor}</IntegrationCardDetails>
    </IntegrationCardShell>
  )
}

function CnbReviewEditor({
  protectedStore,
  hasToken,
  revision,
  onSaved
}: {
  protectedStore: boolean
  hasToken: boolean
  revision: number
  onSaved: () => void
}) {
  const t = useTranslate()
  const id = useId()
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [permissions, setPermissions] = useState<{ revision: number; scopes: string[] | null }>()
  const scopes = permissions?.revision === revision ? permissions.scopes : undefined
  useEffect(() => {
    if (!hasToken) {
      return
    }
    let active = true
    void window.api.cnbReview!.scopes().then(
      (value) => {
        if (active) {
          setPermissions({ revision, scopes: value })
        }
      },
      () => {
        if (active) {
          setPermissions({ revision, scopes: null })
        }
      }
    )
    return () => {
      active = false
    }
  }, [hasToken, revision])
  async function save(value: string | null) {
    if (busy) {
      return
    }
    setBusy(true)
    setError('')
    try {
      await window.api.cnbReview!.setToken(value)
      setToken('')
      onSaved()
    } catch {
      setError(
        t(
          'cnbReview.settings.reviewTokenFailed',
          'Could not update the token. Check the OS keyring.'
        )
      )
    }
    setBusy(false)
  }
  return (
    <div className="grid gap-4">
      <form
        aria-labelledby={`${id}-token-label`}
        className="grid gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          void save(token)
        }}
      >
        <Label id={`${id}-token-label`} htmlFor={`${id}-token`}>
          {t('cnbReview.settings.accessToken', 'Access token')}
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-32 flex-1"
            required
            disabled={!protectedStore || busy}
            id={`${id}-token`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={
              hasToken
                ? t('cnbReview.settings.replaceToken', 'Replace access token')
                : t('cnbReview.settings.accessToken', 'Access token')
            }
          />
          <Button size="sm" variant="outline" disabled={!protectedStore || busy || !token.trim()}>
            {t('cnbReview.settings.saveToken', 'Save token')}
          </Button>
        </div>
        {!protectedStore && (
          <p className="text-xs text-muted-foreground">
            {t(
              'cnbReview.settings.keyringUnavailable',
              'Connect an OS keyring to save a CNB access token.'
            )}
          </p>
        )}
        {hasToken && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 break-words text-xs text-muted-foreground">
              {scopes?.length
                ? `${t('cnbReview.settings.scopes', 'Token scopes')} · ${scopes.join(', ')}`
                : scopes === null
                  ? t('cnbReview.settings.unknown', 'Token scope lookup unavailable.')
                  : t('cnbReview.settings.tokenStored', 'Token stored in the OS keyring.')}
            </p>
            <Button
              variant="ghost"
              type="button"
              size="xs"
              disabled={!protectedStore || busy}
              onClick={() => void save(null)}
            >
              {t('cnbReview.settings.removeToken', 'Remove token')}
            </Button>
          </div>
        )}
      </form>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
