import { useEffect, useId, useState } from 'react'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { restartOrcaFromUi } from '@/lib/app-restart/restart-orca-from-ui'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  parseListenPortInput,
  type ListenPortStatus
} from '../../../../../../shared/remote-runtime/pairing/listen-port'

/** Desktop only: the port paired devices connect to. Read at launch, so a change needs a restart. */
export function ListenPortField(): React.JSX.Element | null {
  const t = useTranslate()
  const id = useId()
  const saved = useAppStoreKey('settings', (settings) => settings?.listenPort ?? null)
  const [status, setStatus] = useState<ListenPortStatus | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [failedDraft, setFailedDraft] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    const refresh = (): void => {
      void window.api.mobile
        .getListenPortStatus()
        .catch(() => null)
        .then((next) => {
          if (current) {
            setStatus(next)
          }
        })
    }
    // Pairing can rebind the listener on another port; the main process reports that here too.
    const unsubscribe = window.api.mobile.onDevicesChanged(refresh)
    refresh()
    return () => {
      current = false
      unsubscribe()
    }
  }, [])

  // Null in the web client and under `orca serve`, which take no port from this setting.
  if (!status) {
    return null
  }

  const commit = (): void => {
    if (draft === null) {
      return
    }
    const port = parseListenPortInput(draft)
    if (port === undefined) {
      setInvalid(true)
      return
    }
    // `saved` lags a pending write, so show the draft until its own write settles and never skip one.
    setFailedDraft(null)
    void appStoreActions.updateSettingsOrThrow({ listenPort: port }).then(
      () => setDraft((current) => (current === draft ? null : current)),
      () => setFailedDraft(draft)
    )
  }

  const restartRequired = saved !== status.pinnedPort
  const moved =
    status.pinnedPort === null &&
    status.boundPort !== null &&
    status.boundPort !== status.defaultPort

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t('settings.listenPort.label', 'Listening port')}</Label>
      <Input
        id={id}
        inputMode="numeric"
        value={draft ?? (saved === null ? '' : String(saved))}
        placeholder={t('settings.listenPort.automatic', 'Automatic')}
        onChange={(event) => {
          setDraft(event.target.value)
          setInvalid(false)
          setFailedDraft(null)
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            commit()
          }
        }}
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-description`}
        className="w-32"
      />
      <div id={`${id}-description`} className="space-y-1 text-xs text-muted-foreground">
        {invalid ? (
          <p role="alert" className="text-destructive">
            {t('settings.listenPort.invalid', 'Enter a port from 1 to 65535, or leave it blank.')}
          </p>
        ) : (
          <p>
            {t(
              'settings.listenPort.description',
              'Orca uses only this port for direct connections from paired devices. Leave it blank to use {{port}}, or another port when that one is taken.',
              { port: status.defaultPort }
            )}
          </p>
        )}
        {draft !== null && draft === failedDraft ? (
          <p role="alert" className="text-destructive">
            {t('sessionHistory.settings.saveError', 'Could not save. Try again.')}
          </p>
        ) : null}
        {status.pinnedPortUnavailable ? (
          <p role="alert" className="text-destructive">
            {t(
              'settings.listenPort.unavailable',
              'Orca couldn’t listen on port {{port}}, so devices can’t connect directly. Free the port or choose another, then restart Orca.',
              { port: status.pinnedPort }
            )}
          </p>
        ) : null}
        {moved ? (
          <p className="text-foreground">
            {t(
              'settings.listenPort.moved',
              'Orca is listening on port {{port}}, not {{defaultPort}}.',
              { port: status.boundPort, defaultPort: status.defaultPort }
            )}
          </p>
        ) : null}
        <div role="status">
          {restartRequired ? (
            <p>
              {t(
                'settings.listenPort.restart',
                'Restart Orca to apply this. Devices paired on another port may need to pair again.'
              )}{' '}
              <Button variant="link" size="inlineText" onClick={() => restartOrcaFromUi(t)}>
                {t('settings.listenPort.restartAction', 'Restart')}
              </Button>
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
