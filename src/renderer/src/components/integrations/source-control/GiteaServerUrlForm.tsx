import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { useCallback, useState } from 'react'
import { Trans } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useMountedRef } from '@/hooks/useMountedRef'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useServerSettingValue } from '@/components/settings/host-scope/use-host-setting'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting
} from '../../../../../shared/settings/host-owned-settings'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { appStoreActions } from '@/store/actions'

const GITEA_BASE_URL_ENV = { baseUrlEnv: 'ORCA_GITEA_API_BASE_URL' }
const GITEA_BASE_URL_ENV_COMPONENTS = {
  baseUrlEnv: <span className="font-mono text-[11px]" />
}

function normalizeGiteaServerInput(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password
    ) {
      return null
    }
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.origin}${pathname}`
  } catch {
    return null
  }
}

export function GiteaServerUrlForm({
  target,
  envOverrideActive = false,
  onSaved
}: {
  target: RuntimeClientTarget | null
  envOverrideActive?: boolean
  onSaved: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const localSavedUrl = useAppStoreKey('settings', (settings) =>
    typeof settings?.giteaApiBaseUrl === 'string' ? settings.giteaApiBaseUrl : ''
  )
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const saveFailedMessage = t(
    'settings.integrations.gitea.saveFailed',
    'Failed to save Gitea server URL.'
  )
  const readRemoteSetting = useCallback(
    (settings: HostSettingsReply): { value: string | null; writable: boolean } | undefined => {
      const value = readHostOwnedSetting(settings, 'giteaApiBaseUrl')
      return value === undefined
        ? undefined
        : { value, writable: hostAcceptsSettingWrite(settings, 'giteaApiBaseUrl') }
    },
    []
  )
  const remote = useServerSettingValue({
    environmentId,
    read: readRemoteSetting,
    updateFailedMessage: saveFailedMessage
  })
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const remoteState = environmentId ? remote.setting : null
  const remoteUnsupported =
    remoteState !== null &&
    (remoteState.state === 'unsupported' ||
      (remoteState.state === 'ready' && !remoteState.value.writable))
  const remoteLoading = remoteState?.state === 'loading'
  const remoteLoadError = remoteState?.state === 'error'
  const savedUrl = environmentId
    ? remoteState?.state === 'ready'
      ? (remoteState.value.value ?? '')
      : ''
    : localSavedUrl
  const value = draft ?? savedUrl
  const disabled = !target || saving || remoteLoading || remoteUnsupported || remoteLoadError

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (disabled) {
      return
    }
    const trimmed = value.trim()
    const nextUrl = trimmed ? normalizeGiteaServerInput(trimmed) : null
    if (trimmed && !nextUrl) {
      setError(
        t(
          'settings.integrations.gitea.invalidServerUrl',
          'Enter a valid http:// or https:// Gitea server URL.'
        )
      )
      return
    }
    setError(null)
    setSaving(true)
    // Resolves to the failure to show, or null once the host has the URL.
    const saveServerUrl = async (): Promise<string | null> => {
      if (!environmentId) {
        try {
          await updateSettingsOrThrow({ giteaApiBaseUrl: nextUrl })
          return null
        } catch (err) {
          return readIpcErrorMessage(err) ?? saveFailedMessage
        }
      }
      // remote.update never rejects: it toasts the host's reason and reports failure here.
      let failed = false
      await remote.update({ giteaApiBaseUrl: nextUrl }, { value: nextUrl, writable: true }, () => {
        failed = true
      })
      return failed ? saveFailedMessage : null
    }
    const failure = await saveServerUrl()
    if (mountedRef.current) {
      setSaving(false)
      if (failure === null) {
        setDraft(null)
      } else {
        setError(failure)
      }
    }
    if (failure === null) {
      onSaved()
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Input
          type="text"
          variant="code"
          value={value}
          disabled={disabled}
          onChange={(event) => {
            setDraft(event.target.value)
            if (error) {
              setError(null)
            }
          }}
          placeholder={t(
            'settings.integrations.gitea.serverUrlPlaceholder',
            'https://git.company.com'
          )}
          aria-label={t('settings.integrations.gitea.serverUrlLabel', 'Gitea server URL')}
          className="h-8"
        />
        <Button type="submit" size="sm" variant="secondary" disabled={disabled}>
          {t('settings.integrations.gitea.saveServerUrl', 'Save')}
        </Button>
      </div>
      {envOverrideActive ? (
        <p className="text-xs text-muted-foreground">
          <Trans
            i18n={i18n}
            defaults={t(
              'settings.integrations.gitea.envOverrideNotice',
              '<baseUrlEnv>{{baseUrlEnv}}</baseUrlEnv> is set in this environment and overrides the URL saved in Settings.',
              GITEA_BASE_URL_ENV
            )}
            values={GITEA_BASE_URL_ENV}
            components={GITEA_BASE_URL_ENV_COMPONENTS}
          />
        </p>
      ) : null}
      {remoteUnsupported ? (
        <p className="text-xs text-muted-foreground">
          <Trans
            i18n={i18n}
            defaults={t(
              'settings.integrations.gitea.remoteHostUnsupported',
              'Update Orca on this host or set <baseUrlEnv>{{baseUrlEnv}}</baseUrlEnv> to configure the Gitea server URL.',
              GITEA_BASE_URL_ENV
            )}
            values={GITEA_BASE_URL_ENV}
            components={GITEA_BASE_URL_ENV_COMPONENTS}
          />
        </p>
      ) : null}
      {remoteLoadError ? (
        <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
          <span>
            {t(
              'settings.integrations.gitea.loadFailed',
              'Could not load the saved Gitea server URL for this host.'
            )}
          </span>
          {/* Why here: a configured card has no Re-check, so nothing else would re-read the host. */}
          <Button type="button" variant="ghost" size="sm" onClick={remote.retry}>
            {t('settings.integrations.gitea.retryLoad', 'Retry')}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  )
}
