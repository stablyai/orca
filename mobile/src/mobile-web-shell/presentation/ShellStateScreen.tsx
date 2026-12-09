import type { ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { currentWebViewProvider } from '../../../modules/orca-mobile-web-shell/src/index'
import { ProtocolBlockScreen } from '../../components/host-connection/ProtocolBlockScreen'
import { feedback, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { HostDisplaySource } from '../../host-descriptors/use-host-display'
import type { DownloadProgressFeed } from './download-progress-feed'
import type {
  MobileWebShellFailureCause,
  MobileWebShellSessionState
} from '../session/mobile-web-shell-session-contract'
import { PageRouteUnavailableScreen } from './PageRouteUnavailableScreen'
import { ShellDownloadProgress } from './ShellDownloadProgress'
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
  if (state.detailKind === 'page-liveness-timeout') {
    return t('webShell.shellStateScreen.renderProcessGone', 'The workspace stopped responding.')
  }
  if (state.reason === 'document-load-failed') {
    return t('webShell.shellStateScreen.documentLoadFailedDetail', 'The page could not be loaded.')
  }
  return null
}

function Centered({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.centered}>{children}</View>
}

function Failed({
  state,
  onRetry,
  onDiagnostics,
  onBackToHosts
}: {
  state: Extract<MobileWebShellSessionState, { kind: 'failed' }>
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
  const hasActions = retryable || onDiagnostics !== undefined
  return (
    <Centered>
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
      {hasActions ? (
        <View style={styles.actions}>
          {retryable ? (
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
      ) : null}
      {onBackToHosts ? (
        <Pressable
          style={({ pressed }) => [styles.backLink, pressed && styles.pressed]}
          accessibilityRole="button"
          hitSlop={8}
          testID="mobile-web-shell-back-to-hosts"
          onPress={onBackToHosts}
        >
          <Text style={styles.backLinkLabel}>
            {t('components.protocolBlockScreen.backToHosts', 'Back to hosts')}
          </Text>
        </Pressable>
      ) : null}
    </Centered>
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
  const styles = useThemedStyles(stylesSheet)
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
          onRetry={onRetry}
          onDiagnostics={onDiagnostics}
          onBackToHosts={onBackToHosts}
        />
      )
    case 'offline':
      return (
        <Centered>
          <Text style={styles.waitingLabel} testID="mobile-web-shell-offline">
            {t(
              'webShell.shellStateScreen.connectToDownload',
              'Connect to this host to download the latest app'
            )}
          </Text>
        </Centered>
      )
    case 'fetching':
      return (
        <Centered>
          <ShellDownloadProgress state={state} feed={downloadProgress} host={host} />
        </Centered>
      )
    case 'checking':
    case 'activating':
      return (
        <Centered>
          <ShellWaitingFrame
            label={
              state.kind === 'activating'
                ? t('webShell.shellStateScreen.openingWorkspace', 'Opening workspace')
                : t('webShell.shellStateScreen.checkingHost', 'Checking host')
            }
          />
        </Centered>
      )
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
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
  waitingLabel: {
    fontSize: typography.bodySize,
    color: colors.textSecondary,
    marginTop: spacing.md,
    textAlign: 'center'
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
  backLink: {
    marginTop: spacing.md,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm
  },
  backLinkLabel: {
    fontSize: typography.metaSize,
    fontWeight: '500',
    color: colors.textMuted
  },
  pressed: {
    opacity: feedback.pressedOpacity
  }
}))
