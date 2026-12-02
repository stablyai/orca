import { useCallback, useEffect, useState } from 'react'
import * as LocalAuthentication from 'expo-local-authentication'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import {
  APP_LOCK_DELAYS,
  loadAppLockPrefs,
  saveAppLockDelay,
  saveAppLockEnabled,
  type AppLockPrefs
} from '../app-lock/lock-prefs'
import { SettingsNote, SettingsScreen, SettingsSection } from './settings-screen-frame'

// Named per option rather than pluralised: each delay is a fixed phrase a translator can word freely.
const DELAY_LABELS: Record<number, [string, string]> = {
  0: ['delayImmediately', 'Immediately'],
  60_000: ['delay1Minute', 'After 1 minute'],
  300_000: ['delay5Minutes', 'After 5 minutes'],
  900_000: ['delay15Minutes', 'After 15 minutes']
}

function delayLabel(t: Translate, delayMs: number): string {
  const [key, fallback] = DELAY_LABELS[delayMs] ?? DELAY_LABELS[300_000]
  return t(`settings.appLock.${key}`, fallback)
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
    })
    return () => {
      disposed = true
    }
  }, [])

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      setPrefs((current) => (current === null ? current : { ...current, enabled }))
      try {
        await saveAppLockEnabled(enabled)
        setError(null)
      } catch {
        setPrefs((current) => (current === null ? current : { ...current, enabled: !enabled }))
        setError(t('settings.appLock.saveFailed', 'Could not save. Try again.'))
      }
    },
    [t]
  )

  const setDelay = useCallback(
    async (delayMs: number) => {
      const previous = prefs?.delayMs
      setPrefs((current) => (current === null ? current : { ...current, delayMs }))
      try {
        await saveAppLockDelay(delayMs)
        setError(null)
      } catch {
        if (previous !== undefined) {
          setPrefs((current) => (current === null ? current : { ...current, delayMs: previous }))
        }
        setError(t('settings.appLock.saveFailed', 'Could not save. Try again.'))
      }
    },
    [prefs?.delayMs, t]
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
                'Set a PIN, pattern, or passcode on this phone first. Without one there is nothing to unlock with.'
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
          disabled={!canEnable}
          onPress={() => void setEnabled(!enabled)}
          accessory={
            <MobileSwitch
              value={enabled}
              onValueChange={(value) => void setEnabled(value)}
              disabled={prefs === null || !canEnable}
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
              onPress={() => void setDelay(delayMs)}
            />
          ))}
        </SettingsSection>
      ) : null}
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
    </SettingsScreen>
  )
}
