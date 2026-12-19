import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { RemoteDesktopAgentServiceState } from '../../../../../shared/remote-desktop/remote-desktop-contract'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { Button } from '../../ui/button'
import { getRemoteDesktopSecureScreensSearchEntry } from './mobile-settings-search'
import { useTranslate } from '@/i18n/use-translate'

/** Never throws; a declined UAC prompt is a choice, so it carries no error. */
async function changeAgentService(
  enabled: boolean
): Promise<{ state: RemoteDesktopAgentServiceState } | { error: string | null }> {
  try {
    return { state: await window.api.remoteDesktop.setAgentServiceEnabled(enabled) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { error: message.includes('cancelled') ? null : message }
  }
}

/** Windows only: installs Topo's SYSTEM service so remote desktop reaches the lock screen and UAC prompts. */
export function RemoteDesktopSecureScreensSetting(): React.JSX.Element | null {
  const t = useTranslate()
  const [state, setState] = useState<RemoteDesktopAgentServiceState | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    void window.api.remoteDesktop
      .getAgentService()
      .then((next) => !cancelled && setState(next))
      .catch(() => !cancelled && setState({ kind: 'unsupported' }))
    return () => {
      cancelled = true
    }
  }, [])

  const apply = useCallback(
    async (enabled: boolean) => {
      setBusy(true)
      const result = await changeAgentService(enabled)
      setBusy(false)
      if ('state' in result) {
        setState(result.state)
      } else if (result.error) {
        toast.error(
          t(
            'auto.components.settings.mobile.RemoteDesktopSecureScreensSetting.failed',
            'Could not change lock screen access.'
          ),
          { description: result.error }
        )
      }
    },
    [t]
  )

  if (state?.kind !== 'available') {
    return null
  }
  const entry = getRemoteDesktopSecureScreensSearchEntry()
  return (
    <SettingsGroup>
      <SearchableSetting
        title={entry.title}
        description={entry.description}
        keywords={entry.keywords}
      >
        <SettingsSwitchRow
          label={entry.title}
          description={t(
            'auto.components.settings.mobile.RemoteDesktopSecureScreensSetting.description',
            'Lets your paired phone and Topo clients unlock this PC and answer administrator (UAC) prompts during remote desktop. Windows asks for administrator approval once to install a background service.'
          )}
          note={
            state.installed && (state.outdated || !state.running) ? (
              <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                <span>
                  {state.outdated
                    ? t(
                        'auto.components.settings.mobile.RemoteDesktopSecureScreensSetting.outdated',
                        'The installed service is from an older Topo version.'
                      )
                    : t(
                        'auto.components.settings.mobile.RemoteDesktopSecureScreensSetting.stopped',
                        'The service is installed but not running.'
                      )}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void apply(true)}
                >
                  {t(
                    'auto.components.settings.mobile.RemoteDesktopSecureScreensSetting.repair',
                    'Update service'
                  )}
                </Button>
              </div>
            ) : null
          }
          checked={state.installed}
          disabled={busy}
          onChange={(enabled) => void apply(enabled)}
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
