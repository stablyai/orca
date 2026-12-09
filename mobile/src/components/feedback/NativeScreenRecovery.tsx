import { Component, useEffect, useRef, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  useNavigationContainerRef,
  usePathname,
  useRouter,
  useSegments,
  type ErrorBoundaryProps
} from 'expo-router'
import { discardInitialLaunchIntent } from '../../navigation/initial-launch-intent'
import { nativeStackReturn } from '../../mobile-web-shell/routing/native-stack-return'
import { recordNativeRenderError } from '../../diagnostics/native-render-log'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

type NativeScreenRecoveryProps = ErrorBoundaryProps & {
  onHome?: () => void
}

export function NativeScreenRecovery({ error, retry, onHome }: NativeScreenRecoveryProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useRouter()
  const navigationContainer = useNavigationContainerRef()
  const pathname = usePathname()
  const route = useRef(useSegments().join('/'))

  useEffect(() => {
    recordNativeRenderError(error, route.current)
  }, [error])

  return (
    <View style={styles.container}>
      <Text style={styles.title}>
        {t('components.nativeScreenRecovery.title', 'Something went wrong')}
      </Text>
      <Pressable
        accessibilityRole="button"
        style={({ pressed }) => [styles.retryButton, pressed && pressedStyle]}
        onPress={() => void retry()}
      >
        <Text style={styles.retryText}>
          {t('components.nativeScreenRecovery.tryAgain', 'Try again')}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        style={({ pressed }) => [styles.homeButton, pressed && pressedStyle]}
        onPress={() => {
          discardInitialLaunchIntent()
          if (onHome) {
            onHome()
            return
          }
          const rootState = navigationContainer.isReady()
            ? navigationContainer.getRootState()
            : undefined
          const onStack = rootState ? nativeStackReturn(rootState, '/') : null
          if (onStack === 'current') {
            void retry()
            return
          }
          if (onStack) {
            // Pop directly to the mounted Home screen (POP_TO / dismissTo('/') crashes Android Fabric).
            navigationContainer.dispatch({
              type: 'POP',
              payload: { count: onStack.count },
              target: onStack.target,
              source: onStack.source
            })
            return
          }
          router.replace('/')
          if (pathname === '/' || pathname === '/index') {
            void retry()
          }
        }}
      >
        <Text style={styles.homeText}>{t('components.nativeScreenRecovery.home', 'Home')}</Text>
      </Pressable>
    </View>
  )
}

type NativeScreenErrorBoundaryProps = {
  children: ReactNode
  onError?: (error: Error) => void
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

  override componentDidCatch(error: unknown): void {
    this.props.onError?.(error instanceof Error ? error : new Error(String(error)))
  }

  private readonly retry = (): Promise<void> =>
    new Promise((resolve) => {
      this.setState({ error: null }, resolve)
    })

  // Unmounting the Stack reseeds expo-router's navigator to root, so clearing the boundary lands on Home.
  private readonly handleHome = (): void => {
    void this.retry()
  }

  override render() {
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
