import { useEffect, useRef, useState } from 'react'
import type {
  AppLaunchAtLoginState,
  AppLaunchAtLoginUpdate
} from '../../../../../shared/app-lifecycle/launch/launch-at-login-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { Button } from '../../ui/button'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralStartupSearchEntries } from './general-startup-search'

type LaunchAtLoginLoadState =
  | { status: 'loading' }
  | { status: 'ready'; value: AppLaunchAtLoginState }
  | { status: 'error' }

function getStartMinimizedDescription(
  platform: NodeJS.Platform,
  t: ReturnType<typeof useTranslate>
): string {
  if (platform === 'win32') {
    return t(
      'settings.general.startup.startMinimized.descriptionWindows',
      'Keep the main window hidden in the system tray when Orca launches at login.'
    )
  }
  if (platform === 'darwin') {
    return t(
      'settings.general.startup.startMinimized.descriptionMac',
      'Keep the main window hidden in the menu bar and Dock when Orca launches at login.'
    )
  }
  return t(
    'settings.general.startup.startMinimized.descriptionLinux',
    'Start Orca minimized to the taskbar when it launches at login.'
  )
}

export function GeneralStartupSettingsSection(): React.JSX.Element | null {
  const isWebClient = isWebClientLocation()
  const t = useTranslate()
  const query = useAppStore((state) => state.settingsSearchQuery)
  const [loadState, setLoadState] = useState<LaunchAtLoginLoadState>({ status: 'loading' })
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const savingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (isWebClient) {
      return
    }
    let cancelled = false
    void window.api.app
      .getLaunchAtLogin()
      .then((nextState) => {
        if (!cancelled) {
          setLoadState({ status: 'ready', value: nextState })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadState({ status: 'error' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [isWebClient, reloadToken])

  if (isWebClient) {
    return null
  }
  if (loadState.status === 'ready' && loadState.value.unavailableReason === 'web-client') {
    return null
  }

  const entries = getGeneralStartupSearchEntries()
  const showLaunchAtLogin = matchesSettingsSearch(query, entries.launchAtLogin)
  const showStartMinimized = matchesSettingsSearch(query, entries.startMinimized)
  if (!showLaunchAtLogin && !showStartMinimized) {
    return null
  }

  const platform = window.api.platform.get().platform
  const startMinimizedDescription = getStartMinimizedDescription(platform, t)
  const readyValue = loadState.status === 'ready' ? loadState.value : null
  const canModify = Boolean(readyValue?.canModify) && !saving
  const openAtLogin = readyValue?.openAtLogin ?? false
  const startMinimized = openAtLogin && Boolean(readyValue?.startMinimized)

  const unavailableNote =
    readyValue?.unavailableReason === 'unpackaged'
      ? t(
          'settings.general.startup.unavailableUnpackaged',
          'Available in the installed desktop app.'
        )
      : readyValue?.unavailableReason === 'unsupported-platform'
        ? t(
            'settings.general.startup.unavailableUnsupportedPlatform',
            'Launch at login is not supported on this platform.'
          )
        : undefined

  const applyUpdate = async (nextUpdate: AppLaunchAtLoginUpdate): Promise<void> => {
    if (savingRef.current || !readyValue?.canModify) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setSaveError(false)
    try {
      const authoritative = await window.api.app.setLaunchAtLogin(nextUpdate)
      if (mountedRef.current) {
        setLoadState({ status: 'ready', value: authoritative })
      }
    } catch {
      if (mountedRef.current) {
        setSaveError(true)
      }
    } finally {
      savingRef.current = false
      if (mountedRef.current) {
        setSaving(false)
      }
    }
  }

  const handleRetryLoad = (): void => {
    setSaveError(false)
    setLoadState({ status: 'loading' })
    setReloadToken((count) => count + 1)
  }

  return (
    <SettingsGroup
      id={GENERAL_SETTING_ANCHORS.startup}
      title={t('settings.general.startup.title', 'Startup')}
      description={unavailableNote}
    >
      {showLaunchAtLogin ? (
        <SearchableSetting
          id={entries.launchAtLogin.id}
          title={entries.launchAtLogin.title}
          description={entries.launchAtLogin.description}
          keywords={entries.launchAtLogin.keywords}
        >
          <SettingsSwitchRow
            label={entries.launchAtLogin.title}
            description={entries.launchAtLogin.description}
            checked={openAtLogin}
            disabled={!canModify}
            onChange={() => {
              void applyUpdate({
                openAtLogin: !openAtLogin,
                startMinimized: !openAtLogin ? startMinimized : false
              })
            }}
          />
        </SearchableSetting>
      ) : null}
      {showStartMinimized ? (
        <SearchableSetting
          id={entries.startMinimized.id}
          title={entries.startMinimized.title}
          description={entries.startMinimized.description}
          keywords={entries.startMinimized.keywords}
        >
          <SettingsSwitchRow
            label={entries.startMinimized.title}
            description={startMinimizedDescription}
            checked={startMinimized}
            disabled={!canModify || !openAtLogin}
            onChange={() => {
              void applyUpdate({
                openAtLogin: true,
                startMinimized: !startMinimized
              })
            }}
          />
        </SearchableSetting>
      ) : null}
      {loadState.status === 'error' ? (
        <div
          data-settings-row=""
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 py-2.5"
        >
          <p className="text-xs text-destructive">
            {t('settings.general.startup.loadError', 'Could not read login startup settings.')}
          </p>
          <Button variant="outline" size="sm" onClick={handleRetryLoad}>
            {t('settings.general.startup.retry', 'Retry')}
          </Button>
        </div>
      ) : null}
      {saveError ? (
        <div data-settings-row="" role="alert" className="py-2.5">
          <p className="text-xs text-destructive">
            {t('settings.general.startup.saveError', 'Could not update login startup settings.')}
          </p>
        </div>
      ) : null}
    </SettingsGroup>
  )
}
