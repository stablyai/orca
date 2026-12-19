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

function enrolled(level: LocalAuthentication.SecurityLevel): boolean {
  return level !== LocalAuthentication.SecurityLevel.NONE
}

/** A fresh enrollment check: a cached answer can be minutes old and the PIN can be gone by now. */
async function currentEnrollment(): Promise<boolean> {
  const level = await LocalAuthentication.getEnrolledLevelAsync().catch(
    () => LocalAuthentication.SecurityLevel.NONE
  )
  return enrolled(level)
}

/**
 * The lock's two settings: whether it asks at all, and how long the app may sit in the background
 * before it does. Kept on this phone, not on the paired computer: it has to work before pairing.
 */
export function AppLockSettingsScreen({ onBack }: { onBack: () => void }) {
  const t = useMobileTranslation()
  const [prefs, setPrefs] = useState<AppLockPrefs | null>(null)
  const [hasCredential, setHasCredential] = useState<boolean | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // One write at a time: a slow failure must not roll back a newer choice.
  const savingRef = useRef(false)
  // Mirrors the preferences for the foreground listener, which must not reload confirmed ones.
  const prefsRef = useRef<AppLockPrefs | null>(null)

  useEffect(() => {
    prefsRef.current = prefs
  }, [prefs])

  useEffect(() => {
    let disposed = false
    void Promise.all([loadAppLockPrefs(), currentEnrollment()]).then(([loaded, enrolledNow]) => {
      if (disposed) {
        return
      }
      setPrefs(loaded)
      setHasCredential(enrolledNow)
      setReadFailed(loaded === null)
    })
    return () => {
      disposed = true
    }
  }, [])

  // The phone can gain or lose its credential while this screen is in the background. The stored
  // preference is re-read only while it is still unknown: no edit is possible in that state, so the
  // read cannot overwrite a newer choice.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        return
      }
      void currentEnrollment().then(setHasCredential)
      if (prefsRef.current !== null) {
        return
      }
      void loadAppLockPrefs().then((loaded) => {
        if (loaded === null) {
          return
        }
        setPrefs(loaded)
        setReadFailed(false)
      })
    })
    return () => subscription.remove()
  }, [])

  const retryRead = useCallback(() => {
    void loadAppLockPrefs().then((loaded) => {
      if (loaded === null) {
        return
      }
      setPrefs(loaded)
      setReadFailed(false)
      setError(null)
    })
  }, [])

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      // Without a confirmed read there is nothing to edit.
      if (savingRef.current || prefs === null) {
        return
      }
      savingRef.current = true
      setSaving(true)
      try {
        if (enabled) {
          // Checked at tap time: the PIN can be removed while this screen sits in the background.
          const enrolledNow = await currentEnrollment()
          if (!enrolledNow) {
            setHasCredential(false)
            setError(
              t(
                'settings.appLock.noCredential',
                'Set a PIN, pattern, or passcode on this phone first.'
              )
            )
            return
          }
          setHasCredential(true)
        }
        setPrefs((current) => (current === null ? current : { ...current, enabled }))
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
  const canEnable = hasCredential === true
  // A credential is required to turn the lock on, never to turn it off: a phone whose PIN was
  // removed must still be able to switch off a lock that is already on.
  const controlsDisabled = prefs === null || saving || (!canEnable && !enabled)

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
          disabled={controlsDisabled}
          onPress={() => void setEnabled(!enabled)}
          accessory={
            <MobileSwitch
              value={enabled}
              onValueChange={(value) => void setEnabled(value)}
              disabled={controlsDisabled}
              accessibilityLabel={t('settings.appLock.requireUnlock', 'Require unlock')}
            />
          }
        />
      </SettingsSection>
      {readFailed ? (
        <SettingsSection footer={t('appLock.readFailed', 'Could not read the lock setting.')}>
          <ListRow title={t('appLock.tryAgain', 'Try again')} accent onPress={retryRead} />
        </SettingsSection>
      ) : null}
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
