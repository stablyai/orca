import type { ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft, CircleAlert, WifiOff } from 'lucide-react-native'
import { currentWebViewProvider } from '../../../modules/orca-mobile-web-shell/src/index'
import { ProtocolBlockScreen } from '../../components/host-connection/ProtocolBlockScreen'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { feedback, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useHostDisplay, type HostDisplaySource } from '../../host-descriptors/use-host-display'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import type { DownloadProgressFeed } from './download-progress-feed'
import type { MobileWebShellSessionState } from '../session/mobile-web-shell-session-contract'
import { PageRouteUnavailableScreen } from './PageRouteUnavailableScreen'
import { ShellDownloadProgress } from './ShellDownloadProgress'
import { ShellWaitingFrame } from './ShellWaitingFrame'
import { failureMessage, openFailureDetail } from './shell-failure-copy'

function ShellChrome({
  host,
  onBackToHosts,
  children
}: {
  host: HostDisplaySource | null
  onBackToHosts?: () => void
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const hostTitle = useHostDisplay(host).title
  const showHeader = onBackToHosts !== undefined || host !== null
  return (
    <View style={styles.screen}>
      {showHeader ? (
        <View style={[styles.headerSafeArea, { paddingTop: insets.top }]}>
          <NavBar
            style={styles.headerBar}
            leading={
              onBackToHosts ? (
                <NavBarButton
                  icon={ChevronLeft}
                  accessibilityLabel={t('common.back', 'Back')}
                  onPress={onBackToHosts}
                />
              ) : undefined
            }
            title={host !== null ? hostTitle : undefined}
          />
        </View>
      ) : null}
      <View style={[styles.centered, { paddingBottom: insets.bottom }]}>{children}</View>
    </View>
  )
}

function ShellWaitingChrome({
  onBackToHosts,
  children
}: {
  onBackToHosts?: () => void
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  // Float the back button over full-screen centering so ShellWaitingFrame matches ShellPageCover with zero jump.
  return (
    <View style={styles.screen}>
      <View style={styles.centered}>{children}</View>
      {onBackToHosts ? (
        <View
          pointerEvents="box-none"
          style={[styles.floatingBack, { top: insets.top + spacing.sm }]}
        >
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={onBackToHosts}
          />
        </View>
      ) : null}
    </View>
  )
}
function ShellActionRow({
  onRetry,
  onDiagnostics
}: {
  onRetry?: () => void
  onDiagnostics?: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  if (!onRetry && !onDiagnostics) {
    return null
  }
  return (
    <View style={styles.actions}>
      {onRetry ? (
        <Pressable
          style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
          accessibilityRole="button"
          testID="mobile-web-shell-retry"
          onPress={onRetry}
        >
          <Text style={styles.retryLabel}>
            {t('webShell.shellStateScreen.tryAgain', 'Try again')}
          </Text>
        </Pressable>
      ) : null}
      {onDiagnostics ? (
        <Pressable
          style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
          accessibilityRole="button"
          testID="mobile-web-shell-diagnostics"
          onPress={onDiagnostics}
        >
          <Text style={styles.secondaryLabel}>
            {t('webShell.shellStateScreen.diagnostics', 'Diagnostics')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

function Offline({
  hostId,
  host,
  onRetry,
  onDiagnostics,
  onBackToHosts
}: {
  hostId: string
  host: HostDisplaySource | null
  onRetry: () => void
  onDiagnostics?: () => void
  onBackToHosts?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const forceReconnect = useForceReconnect()
  return (
    <ShellChrome host={host} onBackToHosts={onBackToHosts}>
      <WifiOff size={24} color={colors.textMuted} strokeWidth={1.75} style={styles.icon} />
      <Text style={styles.failedMessage} testID="mobile-web-shell-offline">
        {t(
          'webShell.shellStateScreen.connectToDownload',
          'Connect to this host to download the latest app'
        )}
      </Text>
      <ShellActionRow
        onRetry={() => {
          void forceReconnect?.(hostId)
          onRetry()
        }}
        onDiagnostics={onDiagnostics}
      />
    </ShellChrome>
  )
}

function Failed({
  state,
  host,
  onRetry,
  onDiagnostics,
  onBackToHosts
}: {
  state: Extract<MobileWebShellSessionState, { kind: 'failed' }>
  host: HostDisplaySource | null
  onRetry: () => void
  onDiagnostics?: () => void
  onBackToHosts?: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  // Retry cannot change a settled isolation gate or give an unsupported WebView the missing fence.
  const retryable = state.reason !== 'isolation-unavailable' && state.reason !== 'status-unreadable'
  const provider = state.reason === 'isolation-unavailable' ? currentWebViewProvider() : null
  // Unknown provider (older binary): a missing feature is still the likely cause.
  const webViewTooOld =
    Platform.OS === 'android' &&
    state.reason === 'isolation-unavailable' &&
    provider?.hasShellFeatures !== true
  const secondaryDetail =
    webViewTooOld && provider
      ? t('webShell.shellStateScreen.webViewInUse', 'This device has {{name}} {{version}}.', {
          name: provider.name,
          version: provider.version
        })
      : openFailureDetail(state, t)
  return (
    <ShellChrome host={host} onBackToHosts={onBackToHosts}>
      <CircleAlert size={24} color={colors.textMuted} strokeWidth={1.75} style={styles.icon} />
      <Text style={styles.failedMessage} testID="mobile-web-shell-failed">
        {webViewTooOld
          ? t(
              'webShell.shellStateScreen.isolationUnavailableAndroid',
              'Orca needs Android System WebView or Chrome 99 or newer. Update it from the Play Store, or pick a newer one in Developer options > WebView implementation.'
            )
          : failureMessage(state.reason, t)}
      </Text>
      {secondaryDetail ? (
        <Text style={styles.failedDetail} testID="mobile-web-shell-failed-detail">
          {secondaryDetail}
        </Text>
      ) : null}
      {state.detail ? (
        <View style={styles.errorBox}>
          <Text
            style={styles.errorText}
            numberOfLines={3}
            selectable
            testID="mobile-web-shell-failed-error"
          >
            {state.detail}
          </Text>
        </View>
      ) : null}
      <ShellActionRow onRetry={retryable ? onRetry : undefined} onDiagnostics={onDiagnostics} />
    </ShellChrome>
  )
}

// What the shell shows natively until its page is ready.
export function ShellStateScreen({
  hostId,
  state,
  onRetry,
  onDiagnostics,
  onBackToHosts,
  downloadProgress,
  host
}: {
  hostId: string
  state: Exclude<MobileWebShellSessionState, { kind: 'ready' }>
  onRetry: () => void
  onDiagnostics?: () => void
  onBackToHosts?: () => void
  downloadProgress: DownloadProgressFeed
  host: HostDisplaySource | null
}) {
  const t = useMobileTranslation()
  switch (state.kind) {
    case 'route-unavailable':
      // Neither this app nor the host's page has the screen; either side may be the one behind.
      return <PageRouteUnavailableScreen hostId={hostId} />
    case 'wall':
      return <ProtocolBlockScreen verdict={state.verdict} />
    case 'failed':
      return (
        <Failed
          state={state}
          host={host}
          onRetry={onRetry}
          onDiagnostics={onDiagnostics}
          onBackToHosts={onBackToHosts}
        />
      )
    case 'offline':
      return (
        <Offline
          hostId={hostId}
          host={host}
          onRetry={onRetry}
          onDiagnostics={onDiagnostics}
          onBackToHosts={onBackToHosts}
        />
      )
    case 'fetching':
      return (
        <ShellWaitingChrome onBackToHosts={onBackToHosts}>
          <ShellDownloadProgress state={state} feed={downloadProgress} host={host} />
        </ShellWaitingChrome>
      )
    case 'checking':
    case 'activating':
      return (
        <ShellWaitingChrome onBackToHosts={onBackToHosts}>
          <ShellWaitingFrame
            label={
              state.kind === 'activating'
                ? t('webShell.shellStateScreen.openingWorkspace', 'Opening workspace')
                : t('webShell.shellStateScreen.checkingHost', 'Checking host')
            }
          />
        </ShellWaitingChrome>
      )
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  screen: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  headerSafeArea: {
    backgroundColor: colors.bgBase
  },
  headerBar: {
    borderBottomColor: 'transparent'
  },
  floatingBack: {
    position: 'absolute',
    left: spacing.md,
    zIndex: 1
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgBase,
    paddingHorizontal: spacing.xl
  },
  icon: {
    marginBottom: spacing.md
  },
  failedMessage: {
    maxWidth: 320,
    fontSize: 15,
    fontWeight: '600',
    color: colors.textPrimary,
    textAlign: 'center',
    marginBottom: spacing.xs
  },
  failedDetail: {
    maxWidth: 320,
    fontSize: typography.bodySize,
    lineHeight: 20,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.xs
  },
  errorBox: {
    maxWidth: 320,
    marginTop: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.bgPanel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  errorText: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    lineHeight: 17,
    color: colors.textMuted,
    textAlign: 'center'
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.sm,
    marginTop: spacing.lg
  },
  retryButton: {
    minHeight: 44,
    justifyContent: 'center',
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.control
  },
  retryLabel: {
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.textPrimary
  },
  secondaryButton: {
    minHeight: 44,
    justifyContent: 'center',
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.control
  },
  secondaryLabel: {
    fontSize: typography.bodySize,
    fontWeight: '600',
    color: colors.textSecondary
  },
  pressed: {
    opacity: feedback.pressedOpacity
  }
}))
