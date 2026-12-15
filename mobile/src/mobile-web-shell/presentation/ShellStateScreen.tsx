import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { CircleAlert, WifiOff } from 'lucide-react-native'
import { currentWebViewProvider } from '../../../modules/orca-mobile-web-shell/src/index'
import { ProtocolBlockScreen } from '../../components/host-connection/ProtocolBlockScreen'
import { feedback, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { HostDisplaySource } from '../../host-descriptors/use-host-display'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import type { DownloadProgressFeed } from './download-progress-feed'
import type {
  MobileWebShellFailureCause,
  MobileWebShellSessionState
} from '../session/mobile-web-shell-session-contract'
import { PageRouteUnavailableScreen } from './PageRouteUnavailableScreen'
import { ShellDownloadProgress } from './ShellDownloadProgress'
import { ShellChrome, ShellWaitingChrome } from './ShellStateChrome'
import { ShellWaitingFrame } from './ShellWaitingFrame'

function failureMessage(reason: MobileWebShellFailureCause, t: Translate): string {
  switch (reason) {
    case 'isolation-unavailable':
      return t(
        'webShell.shellStateScreen.isolationUnavailable',
        "This device's WebView is too old to open the workspace safely."
      )
    case 'download-failed':
      return t(
        'webShell.shellStateScreen.downloadFailed',
        'The latest app could not be downloaded from this host.'
      )
    case 'host-profile-unreadable':
      return t(
        'webShell.shellStateScreen.hostProfileUnreadable',
        'Could not read this host on your device. Try again.'
      )
    case 'status-unreadable':
      return t(
        'webShell.shellStateScreen.statusUnreadable',
        "Could not read this host's status. Go back and reopen it."
      )
    case 'render-process-gone':
      return t('webShell.shellStateScreen.renderProcessGone', 'The workspace stopped responding.')
    case 'generation-unreadable':
    case 'document-load-failed':
    case 'page-fault':
      return t(
        'webShell.shellStateScreen.documentLoadFailed',
        'The downloaded app could not be opened.'
      )
  }
}

function openFailureDetail(
  state: Extract<MobileWebShellSessionState, { kind: 'failed' }>,
  t: Translate
): string | null {
  if (state.sameBuildFailed) {
    return t(
      'webShell.shellStateScreen.sameBuildFailed',
      'Your computer is still serving the same app build. Update Orca on your computer or check diagnostics.'
    )
  }
  if (state.reason === 'generation-unreadable') {
    return t(
      'webShell.shellStateScreen.generationUnreadableDetail',
      'The cached app files could not be read.'
    )
  }
  if (state.reason === 'page-fault') {
    return t(
      'webShell.shellStateScreen.pageFaultDetail',
      'The app ran into an error while opening.'
    )
  }
  if (state.detailKind === 'document-load-deadline') {
    return t(
      'webShell.shellStateScreen.documentLoadTimeoutDetail',
      'The app took too long to load.'
    )
  }
  if (state.detailKind === 'page-ready-deadline') {
    return t(
      'webShell.shellStateScreen.pageReadyTimeoutDetail',
      'The app loaded, but did not finish starting.'
    )
  }
  if (state.reason === 'document-load-failed') {
    return t('webShell.shellStateScreen.documentLoadFailedDetail', 'The page could not be loaded.')
  }
  return null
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
