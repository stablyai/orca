import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { usePathname, useRouter, useSegments, type ErrorBoundaryProps } from 'expo-router'
import { discardInitialLaunchIntent } from '../../navigation/initial-launch-intent'
import { recordNativeRenderError } from '../../diagnostics/native-render-log'
import { recordNativeScreenCrash } from '../../diagnostics/crash/mobile-crash-capture'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

type NativeScreenRecoveryProps = ErrorBoundaryProps & {
  onHome: () => void
}

function isHomePath(pathname: string): boolean {
  return pathname === '/' || pathname === '/index'
}

export function NativeScreenRecovery({ error, retry, onHome }: NativeScreenRecoveryProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useRouter()
  const pathname = usePathname()
  const route = useRef(useSegments().join('/'))
  const initialPathname = useRef(pathname)
  const [pendingHomeReset, setPendingHomeReset] = useState(false)

  useEffect(() => {
    recordNativeRenderError(error, route.current)
    recordNativeScreenCrash(error, route.current)
  }, [error])

  useEffect(() => {
    if (pendingHomeReset && isHomePath(pathname)) {
      onHome()
    }
  }, [onHome, pathname, pendingHomeReset])

  // Warm crashes unmount Stack and reseed expo-router to Home, so Retry would just land on Home.
  const canRetryCurrentScreen = isHomePath(initialPathname.current) || !isHomePath(pathname)

  const handleGoHome = () => {
    if (pendingHomeReset) {
      return
    }
    discardInitialLaunchIntent()
    if (isHomePath(pathname)) {
      onHome()
      return
    }
    // Cold-start deep-link crash: wait for replace('/') to commit before clearing the boundary.
    setPendingHomeReset(true)
    router.replace('/')
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>
        {t('components.nativeScreenRecovery.title', 'Something went wrong')}
      </Text>
      {canRetryCurrentScreen ? (
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [styles.retryButton, pressed && pressedStyle]}
          onPress={() => void retry()}
        >
          <Text style={styles.retryText}>
            {t('components.nativeScreenRecovery.tryAgain', 'Try again')}
          </Text>
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        style={({ pressed }) => [
          canRetryCurrentScreen ? styles.homeButton : styles.retryButton,
          pressed && pressedStyle
        ]}
        onPress={handleGoHome}
      >
        <Text style={canRetryCurrentScreen ? styles.homeText : styles.retryText}>
          {t('components.nativeScreenRecovery.home', 'Home')}
        </Text>
      </Pressable>
    </View>
  )
}

type NativeScreenErrorBoundaryProps = {
  children: ReactNode
  /** Draws the crash in place (a Home tab) instead of the whole-screen recovery; `logRoute` names it in the log. */
  fallback?: (props: { error: Error; retry: () => Promise<void> }) => ReactNode
  logRoute?: string
}

type NativeScreenErrorBoundaryState = {
  error: Error | null
}

/** Isolates UI render crashes below long-lived transport/query providers so host sockets stay up. */
export class NativeScreenErrorBoundary extends Component<
  NativeScreenErrorBoundaryProps,
  NativeScreenErrorBoundaryState
> {
  override state: NativeScreenErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: unknown): NativeScreenErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error))
    }
  }

  private readonly retry = (): Promise<void> =>
    new Promise((resolve) => {
      this.setState({ error: null }, resolve)
    })

  // Unmounting the Stack reseeds expo-router's navigator to root, so clearing the boundary lands on Home.
  private readonly handleHome = (): void => {
    void this.retry()
  }

  override componentDidCatch(error: unknown): void {
    if (this.props.fallback) {
      recordNativeRenderError(error, this.props.logRoute ?? '')
    }
  }

  override render() {
    if (this.state.error && this.props.fallback) {
      return this.props.fallback({ error: this.state.error, retry: this.retry })
    }
    if (this.state.error) {
      return (
        <NativeScreenRecovery
          error={this.state.error}
          retry={this.retry}
          onHome={this.handleHome}
        />
      )
    }
    return this.props.children
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    justifyContent: 'center',
    backgroundColor: colors.bgBase,
    padding: spacing.xl,
    gap: spacing.md
  },
  title: {
    color: colors.textPrimary,
    fontSize: typography.titleSize,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: spacing.sm
  },
  retryButton: {
    backgroundColor: colors.surfaceBright,
    borderRadius: radii.control,
    padding: spacing.md,
    alignItems: 'center'
  },
  retryText: { color: colors.bgBase, fontSize: typography.bodySize, fontWeight: '600' },
  homeButton: { padding: spacing.md, alignItems: 'center' },
  homeText: { color: colors.textPrimary, fontSize: typography.bodySize }
}))
