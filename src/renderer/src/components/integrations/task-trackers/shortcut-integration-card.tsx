import { useState } from 'react'
import { ExternalLink, LoaderCircle, Unlink } from 'lucide-react'
import { ShortcutIcon } from '@/components/icons/ShortcutIcon'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useTranslate } from '@/i18n/use-translate'
import {
  refreshShortcutConnection,
  setShortcutConnected,
  useShortcutConnected,
  useShortcutConnectionReadFailed
} from '@/lib/shortcut/shortcut-connection-store'
import {
  IntegrationCardDetails,
  IntegrationCardShell
} from '../presentation/integration-card-shell'
import { INTEGRATION_SETTING_TARGET_IDS } from '../../settings/integrations/integrations-search'

const API_TOKENS_URL = 'https://app.shortcut.com/settings/account/api-tokens'

async function saveShortcutToken(apiToken: string): Promise<'ok' | 'invalid-token' | 'failed'> {
  try {
    const result = await window.api.shortcut.connect({ apiToken })
    return result.ok ? 'ok' : result.error
  } catch {
    return 'failed'
  }
}

async function removeShortcutToken(): Promise<boolean> {
  try {
    await window.api.shortcut.disconnect()
    return true
  } catch {
    return false
  }
}

/** Saves a Shortcut API token that story hover cards read with; it never writes to Shortcut. */
export function ShortcutIntegrationCard(): React.JSX.Element {
  const t = useTranslate()
  const connected = useShortcutConnected()
  const readFailed = useShortcutConnectionReadFailed()
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const connect = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    const outcome = await saveShortcutToken(token)
    setBusy(false)
    if (outcome === 'ok') {
      setToken('')
      setShortcutConnected(true)
    } else {
      setError(
        outcome === 'invalid-token'
          ? t(
              'components.integrations.shortcut.invalidToken',
              'Shortcut did not accept this token.'
            )
          : t('components.integrations.shortcut.connectFailed', 'Could not reach Shortcut.')
      )
    }
  }

  const disconnect = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    const removed = await removeShortcutToken()
    setBusy(false)
    if (removed) {
      setShortcutConnected(false)
    } else {
      setError(
        t(
          'components.integrations.shortcut.disconnectFailed',
          'Could not remove the saved Shortcut token.'
        )
      )
    }
  }

  return (
    <IntegrationCardShell
      icon={<ShortcutIcon className="size-5" />}
      name="Shortcut"
      settingsSectionId={INTEGRATION_SETTING_TARGET_IDS.shortcut}
      description={t(
        'components.integrations.shortcut.description',
        'Hover a Shortcut story link in chat to see its status. Read-only.'
      )}
      checking={connected === null && !readFailed}
      statusTone={connected ? 'connected' : 'attention'}
      statusLabel={
        connected
          ? t('components.integrations.shortcut.connected', 'Connected')
          : connected === null && readFailed
            ? t('components.integrations.shortcut.statusFailed', 'Status unavailable')
            : t('components.integrations.shortcut.notConnected', 'Not connected')
      }
    >
      {connected === null && readFailed ? (
        <IntegrationCardDetails>
          <div className="flex items-center gap-3">
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
              {t(
                'components.integrations.shortcut.statusFailedDetail',
                'Could not check whether a token is saved.'
              )}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={refreshShortcutConnection}>
              {t('components.integrations.shortcut.retry', 'Retry')}
            </Button>
          </div>
        </IntegrationCardDetails>
      ) : null}
      {connected !== null ? (
        <IntegrationCardDetails>
          {connected ? (
            <div className="flex items-center gap-3">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                {t('components.integrations.shortcut.saved', 'An API token is saved.')}
              </p>
              <button
                onClick={() => void disconnect()}
                disabled={busy}
                aria-label={t('components.integrations.shortcut.disconnect', 'Disconnect Shortcut')}
                className="rounded-md p-1 text-muted-foreground/50 transition-colors hover:text-destructive"
              >
                {busy ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <Unlink className="size-3.5" />
                )}
              </button>
            </div>
          ) : (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                void connect()
              }}
            >
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder={t('components.integrations.shortcut.tokenPlaceholder', 'API token')}
                aria-label={t('components.integrations.shortcut.tokenLabel', 'Shortcut API token')}
                className="min-w-48 flex-1"
              />
              <Button type="submit" size="sm" disabled={busy || !token.trim()}>
                {busy ? <LoaderCircle className="mr-1.5 size-3.5 animate-spin" /> : null}
                {t('components.integrations.shortcut.connect', 'Connect')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={(event) => openAppHttpLink(API_TOKENS_URL, { event })}
              >
                <ExternalLink className="mr-1.5 size-3.5" />
                {t('components.integrations.shortcut.getToken', 'Get a token')}
              </Button>
            </form>
          )}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </IntegrationCardDetails>
      ) : null}
    </IntegrationCardShell>
  )
}
