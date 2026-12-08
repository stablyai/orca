import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import * as LocalAuthentication from 'expo-local-authentication'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import {
  APP_LOCK_DELAYS,
  cachedAppLockPrefs,
  loadAppLockPrefs,
  saveAppLockDelay,
  saveAppLockEnabled,
  type AppLockPrefs
} from '../app-lock/lock-prefs'
import { SettingsNote, SettingsScreen, SettingsSection } from './settings-screen-frame'

// One literal t() call per option: the localization extractor cannot see a built key, and CI
// requires these to reach the English runtime catalog.
function delayLabel(t: Translate, delayMs: number): string {
  switch (delayMs) {
    case 0:
      return t('settings.appLock.delayImmediately', 'Immediately')
    case 60_000:
      return t('settings.appLock.delay1Minute', 'After 1 minute')
    case 300_000:
      return t('settings.appLock.delay5Minutes', 'After 5 minutes')
    case 900_000:
      return t('settings.appLock.delay15Minutes', 'After 15 minutes')
    default:
      return t('settings.appLock.delay5Minutes', 'After 5 minutes')
  }
}

/**
 * The lock's two settings: whether it asks at all, and how long the app may sit in the background
 * before it does. Kept on this phone, not on the paired computer: it has to work before pairing.
 */
export function AppLockSettingsScreen({ onBack }: { onBack: () => void }) {
  const t = useMobileTranslation()
  const [prefs, setPrefs] = useState<AppLockPrefs | null>(null)
  const [hasCredential, setHasCredential] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // One write at a time: a slow failure must not roll back a newer choice.
  const savingRef = useRef(false)

  useEffect(() => {
    let disposed = false
    void Promise.all([
      loadAppLockPrefs(),
      LocalAuthentication.getEnrolledLevelAsync().catch(
        () => LocalAuthentication.SecurityLevel.NONE
      )
    ]).then(([loaded, level]) => {
      if (disposed) {
        return
      }
      setPrefs(loaded)
      setHasCredential(level !== LocalAuthentication.SecurityLevel.NONE)
      setError(loaded === null ? t('appLock.readFailed', 'Could not read the lock setting.') : null)
    })
    return () => {
      disposed = true
    }
  }, [t])

  // The phone can gain or lose its PIN while this screen is in the background, so re-check it.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || savingRef.current) {
        return
      }
      void LocalAuthentication.getEnrolledLevelAsync()
        .catch(() => LocalAuthentication.SecurityLevel.NONE)
        .then((level) => setHasCredential(level !== LocalAuthentication.SecurityLevel.NONE))
      void loadAppLockPrefs().then((loaded) => {
        if (loaded === null) {
          return
        }
        setPrefs(loaded)
        setError(null)
      })
    })
    return () => subscription.remove()
  }, [])

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      // Without a confirmed read there is nothing to edit: the switch and the row stay disabled.
      if (savingRef.current || prefs === null) {
        return
      }
      savingRef.current = true
      setSaving(true)
      setPrefs((current) => (current === null ? current : { ...current, enabled }))
      try {
        await saveAppLockEnabled(enabled)
        setError(null)
      } catch {
        setPrefs(cachedAppLockPrefs())
        setError(t('settings.appLock.saveFailed', 'Could not save. Try again.'))
      } finally {
        savingRef.current = false
        setSaving(false)
      }
    },
    [prefs, t]
  )

  const setDelay = useCallback(
    async (delayMs: number) => {
      if (savingRef.current || prefs === null) {
        return
      }
      savingRef.current = true
      setSaving(true)
      setPrefs((current) => (current === null ? current : { ...current, delayMs }))
      try {
        await saveAppLockDelay(delayMs)
        setError(null)
      } catch {
        setPrefs(cachedAppLockPrefs())
        setError(t('settings.appLock.saveFailed', 'Could not save. Try again.'))
      } finally {
        savingRef.current = false
        setSaving(false)
      }
    },
    [prefs, t]
  )

  const enabled = prefs?.enabled === true
  // Nothing to unlock with: offering the switch would lock the person out of their own app.
  const canEnable = hasCredential === true

  return (
    <SettingsScreen title={t('settings.appLock.title', 'App lock')} onBack={onBack}>
      <SettingsSection
        first
        footer={
          hasCredential === false
            ? t(
                'settings.appLock.noCredential',
                'Set a PIN, pattern, or passcode on this phone first.'
              )
            : t(
                'settings.appLock.footer',
                'Asks for Face ID, a fingerprint, or your phone\u2019s PIN when Orca opens or comes back from the background.'
              )
        }
      >
        <ListRow
          title={t('settings.appLock.requireUnlock', 'Require unlock')}
          subtitle={t(
            'settings.appLock.requireUnlockSubtitle',
            'Sessions stay connected and notifications keep arriving while locked.'
          )}
          disabled={prefs === null || !canEnable || saving}
          onPress={() => void setEnabled(!enabled)}
          accessory={
            <MobileSwitch
              value={enabled}
              onValueChange={(value) => void setEnabled(value)}
              disabled={prefs === null || !canEnable || saving}
              accessibilityLabel={t('settings.appLock.requireUnlock', 'Require unlock')}
            />
          }
        />
      </SettingsSection>
      {enabled ? (
        <SettingsSection title={t('settings.appLock.lockAfter', 'Lock after')} radioGroup>
          {APP_LOCK_DELAYS.map((delayMs) => (
            <ListRow
              key={delayMs}
              title={delayLabel(t, delayMs)}
              selected={prefs?.delayMs === delayMs}
              accessibilityRole="radio"
              disabled={saving}
              onPress={() => void setDelay(delayMs)}
            />
          ))}
        </SettingsSection>
      ) : null}
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
    </SettingsScreen>
  )
}
