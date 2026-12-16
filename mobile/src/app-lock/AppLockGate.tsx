import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AppState, BackHandler, Keyboard, Platform, Pressable, Text, View } from 'react-native'
import * as LocalAuthentication from 'expo-local-authentication'
import { OrcaLogo } from '../components/icons/OrcaLogo'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { feedback, pressedStyle, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { cachedAppLockPrefs, loadAppLockPrefs, type AppLockPrefs } from './lock-prefs'
import { shouldLock } from './should-lock'
import { setAppLockLocked } from './app-lock-state'

const AUTH_TIMEOUT_MS = 120_000

// Android-only in expo-local-authentication; a no-op elsewhere and when no prompt is standing.
async function cancelPendingAuth(): Promise<void> {
  if (Platform.OS !== 'android') {
    return
  }
  try {
    await LocalAuthentication.cancelAuthenticate()
  } catch {
    // Already gone.
  }
}

let firstRead: Promise<AppLockPrefs | null> | null = null

// The splash waits on this read, so the app never paints its sessions and then covers them.
export function appLockReady(): Promise<AppLockPrefs | null> {
  firstRead ??= loadAppLockPrefs()
  return firstRead
}

/**
 * Covers the app while the lock is on. A UI gate only: sessions stay connected and notifications
 * keep arriving, which is what makes a locked phone still useful.
 */
export function AppLockGate({ children }: { children: ReactNode }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [locked, setLocked] = useState(false)
  // The preference could not be read: the lock stays up and offers a retry instead of opening.
  const [unknown, setUnknown] = useState(false)
  const [asking, setAsking] = useState(false)
  const askingRef = useRef(false)
  // Mirrors `locked` for the AppState listener, which would otherwise re-prompt while already locked.
  const lockedRef = useRef(false)
  // One place updates every view of the lock: state, the listener ref, and the shared flag.
  const changeLocked = useCallback((next: boolean) => {
    lockedRef.current = next
    setAppLockLocked(next)
    setLocked(next)
  }, [])
  const backgroundedAt = useRef<number | null>(null)
  const previousState = useRef(AppState.currentState)

  const unlock = useCallback(async () => {
    if (askingRef.current) {
      return
    }
    askingRef.current = true
    setAsking(true)
    // Backstop: if the prompt callback is lost (the activity paused mid-prompt), the await below
    // would never settle and the button would stay disabled for the life of the process.
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('authentication timed out')), AUTH_TIMEOUT_MS)
    })
    try {
      const result = await Promise.race([
        LocalAuthentication.authenticateAsync({
          promptMessage: t('appLock.prompt', 'Unlock Orca'),
          // The phone's PIN, pattern or passcode is a fallback, not just a biometric.
          disableDeviceFallback: false
        }),
        timedOut
      ])
      // Cancelling or failing leaves the app locked; only a success clears it.
      if (result.success) {
        changeLocked(false)
      }
    } catch {
      // Cancelled, failed, or timed out: dismiss any prompt still standing and stay locked.
      void cancelPendingAuth()
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      askingRef.current = false
      setAsking(false)
    }
  }, [changeLocked, t])

  useEffect(() => {
    let disposed = false
    void appLockReady().then((loaded) => {
      if (disposed) {
        return
      }
      if (loaded === null) {
        changeLocked(true)
        setUnknown(true)
        return
      }
      changeLocked(loaded.enabled)
    })
    return () => {
      disposed = true
    }
  }, [changeLocked])

  const applyLockFromPrefs = useCallback(
    (prefs: AppLockPrefs | null) => {
      // An unreadable preference is not permission to open, so it holds the lock.
      if (prefs === null) {
        changeLocked(true)
        setUnknown(true)
        return
      }
      if (
        !shouldLock({
          enabled: prefs.enabled,
          backgroundedAt: backgroundedAt.current,
          now: Date.now(),
          delayMs: prefs.delayMs
        })
      ) {
        return
      }
      changeLocked(true)
      void unlock()
    },
    [changeLocked, unlock]
  )

  const retryRead = useCallback(async () => {
    const prefs = await loadAppLockPrefs()
    if (prefs === null) {
      return
    }
    setUnknown(false)
    if (!prefs.enabled) {
      changeLocked(false)
      return
    }
    void unlock()
  }, [changeLocked, unlock])

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      const resumed = previousState.current === 'background' && next === 'active'
      previousState.current = next
      if (next === 'background') {
        backgroundedAt.current = Date.now()
        // A prompt left standing loses its callback when the activity pauses; cancel it so the
        // pending unlock settles and the button is not stuck disabled after resume.
        if (askingRef.current) {
          void cancelPendingAuth()
        }
        return
      }
      if (!resumed || lockedRef.current) {
        return
      }
      // Decide from the cache in the same tick: a disk read here paints the sessions for a few frames
      // before the overlay appears. The cache is refreshed whenever the setting is read or written.
      const prefs = cachedAppLockPrefs()
      if (prefs === null) {
        void loadAppLockPrefs().then(applyLockFromPrefs)
        return
      }
      applyLockFromPrefs(prefs)
    })
    return () => subscription.remove()
  }, [applyLockFromPrefs, unlock])

  useEffect(() => {
    if (!locked) {
      return
    }
    // A focused keyboard field still takes hardware keys under the overlay, so dismiss it.
    Keyboard.dismiss()
    // Back must not reveal the sessions under the lock.
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => true)
    return () => subscription.remove()
  }, [locked])

  return (
    <View style={styles.fill}>
      <View
        style={styles.fill}
        // While locked, nothing behind the sheet reaches a screen reader.
        importantForAccessibility={locked ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </View>
      {locked ? (
        <View style={styles.overlay} accessibilityViewIsModal>
          <OrcaLogo size={44} />
          <Text style={styles.title}>{t('appLock.locked', 'Orca is locked')}</Text>
          <Text style={styles.subtitle}>
            {unknown
              ? t('appLock.readFailed', 'Could not read the lock setting.')
              : t('appLock.lockedDetail', 'Unlock to see your sessions and send anything.')}
          </Text>
          <Pressable
            onPress={() => void (unknown ? retryRead() : unlock())}
            disabled={asking}
            accessibilityRole="button"
            accessibilityState={{ disabled: asking, busy: asking }}
            style={({ pressed }) => [
              styles.button,
              pressed && pressedStyle,
              asking && styles.buttonDisabled
            ]}
          >
            <Text style={styles.buttonText}>
              {unknown ? t('appLock.tryAgain', 'Try again') : t('appLock.unlock', 'Unlock')}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fill: { flex: 1 },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl,
    backgroundColor: colors.bgBase
  },
  title: {
    color: colors.textPrimary,
    fontSize: typography.titleSize,
    fontWeight: '600'
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: typography.bodySize,
    textAlign: 'center'
  },
  button: {
    marginTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.control,
    backgroundColor: colors.textPrimary
  },
  buttonDisabled: { opacity: feedback.disabledOpacity },
  buttonText: {
    color: colors.bgBase,
    fontSize: typography.bodySize,
    fontWeight: '600'
  }
}))
