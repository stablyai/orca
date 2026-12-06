import { useState } from 'react'
import { ExternalLink, Loader2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  clearWakaTimeOAuthTokenForHost,
  setWakaTimeOAuthTokenForHost
} from '@/runtime/wakatime/wakatime-host-client'
import { setWakaTimeHostStatusSnapshot } from '@/runtime/wakatime/wakatime-status-store'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WakaTimeStatusSnapshot } from '../../../../../shared/wakatime/wakatime-types'
import { SettingsRow } from '../form-controls/SettingsFormControls'

export function WakaTimeOAuthTokenRow({
  target,
  snapshot
}: {
  target: RuntimeClientTarget
  snapshot: WakaTimeStatusSnapshot | null
}): React.JSX.Element {
  const t = useTranslate()
  const [tokenDraft, setTokenDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSave = async (): Promise<void> => {
    const trimmed = tokenDraft.trim()
    if (!trimmed) {
      return
    }
    setSaving(true)
    setError(null)
    await runWithFinally(
      async () => {
        try {
          const next = await setWakaTimeOAuthTokenForHost(target, trimmed)
          if (next) {
            setWakaTimeHostStatusSnapshot(target, next)
          }
          setTokenDraft('')
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err))
        }
      },
      () => setSaving(false)
    )
  }

  const handleClear = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    await runWithFinally(
      async () => {
        const next = await clearWakaTimeOAuthTokenForHost(target)
        if (next) {
          setWakaTimeHostStatusSnapshot(target, next)
        }
      },
      () => setSaving(false)
    )
  }

  const sourceLabel = snapshot
    ? snapshot.oauthTokenSource === 'orca'
      ? t(
          'wakatime.oauth.sourceOrca',
          'Stored encrypted in Orca. Used to read today’s hours and project breakdown.'
        )
      : snapshot.oauthTokenSource === 'env'
        ? t('wakatime.oauth.sourceEnv', 'Using WAKATIME_OAUTH_TOKEN.')
        : t(
            'wakatime.oauth.sourceNone',
            'Optional personal OAuth token from wakatime.com/oauth to read today’s hours (API keys are write-only).'
          )
    : t('wakatime.keySource.loading', 'Checking…')

  return (
    <SettingsRow
      label={t('wakatime.oauth.title', 'Personal OAuth token (today’s hours)')}
      description={sourceLabel}
      alignTop
      control={
        <div className="flex flex-col items-end gap-1.5">
          <div className="flex items-center gap-2">
            <Input
              type="password"
              variant="code"
              value={tokenDraft}
              onChange={(event) => setTokenDraft(event.target.value)}
              placeholder={
                snapshot?.hasOAuthToken
                  ? t('wakatime.oauth.replacePlaceholder', 'Enter new OAuth token…')
                  : t('wakatime.oauth.placeholder', 'wakatok-…')
              }
              className="h-8 w-56"
              aria-invalid={error !== null}
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={saving || !tokenDraft.trim()}
              onClick={() => void handleSave()}
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('wakatime.actions.save', 'Save')}
            </Button>
            {snapshot?.oauthTokenSource === 'orca' ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => void handleClear()}
                aria-label={t('wakatime.oauth.clear', 'Clear stored OAuth token')}
              >
                <Trash2 className="size-3.5" />
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openAppHttpLink('https://wakatime.com/oauth')}
              >
                <ExternalLink className="size-3.5" />
                {t('wakatime.oauth.getToken', 'Get token')}
              </Button>
            )}
          </div>
          {error ? <p className="text-2xs text-destructive">{error}</p> : null}
        </div>
      }
    />
  )
}
