import type { ReactNode } from 'react'
import { Platform, StyleSheet } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { currentWebViewProvider } from '../../../modules/orca-mobile-web-shell/src/index'
import { ProtocolBlockScreen } from '../../components/host-connection/ProtocolBlockScreen'
import { Button } from '../../ui/components/Button'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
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
  if (state.reason === 'document-load-failed') {
    return t('webShell.shellStateScreen.documentLoadFailedDetail', 'The page could not be loaded.')
  }
  return null
}

// Paper's EmptyState frame: centred in the content area, 32 in from the edges.
function Centered({ children }: { children: ReactNode }) {
  return <View className="flex-1 items-center justify-center bg-background px-8">{children}</View>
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
  const colors = useUiColors()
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
    // Paper's EmptyState anatomy, with the error text and up to three ways out it can't hold.
    <Centered>
      <Icon icon={CircleAlert} size={32} color={colors.mutedForeground} />
      <View className="max-w-[320px] items-center gap-1 pt-3">
        <Text variant="title" className="text-center" testID="mobile-web-shell-failed">
          {webViewTooOld
            ? t(
                'webShell.shellStateScreen.isolationUnavailableAndroid',
                'Orca needs Android System WebView or Chrome 99 or newer. Update it from the Play Store, or pick a newer one in Developer options > WebView implementation.'
              )
            : failureMessage(state.reason, t)}
        </Text>
        {secondaryDetail ? (
          <Text
            variant="subhead"
            tone="muted"
            className="text-center"
            testID="mobile-web-shell-failed-detail"
          >
            {secondaryDetail}
          </Text>
        ) : null}
      </View>
      {state.detail ? (
        <View
          className="mt-3 max-w-[320px] rounded-md border-separator bg-card px-3 py-2"
          style={{ borderWidth: StyleSheet.hairlineWidth }}
        >
          <Text
            variant="mono"
            tone="muted"
            className="text-center"
            numberOfLines={3}
            selectable
            testID="mobile-web-shell-failed-error"
          >
            {state.detail}
          </Text>
        </View>
      ) : null}
      {hasActions || onBackToHosts ? (
        <View className="items-center gap-3 pt-6">
          {retryable ? (
            <Button
              label={t('webShell.shellStateScreen.tryAgain', 'Try again')}
              testID="mobile-web-shell-retry"
              onPress={onRetry}
            />
          ) : null}
          {onDiagnostics ? (
            <Button
              variant={retryable ? 'secondary' : 'primary'}
              label={t('webShell.shellStateScreen.diagnostics', 'Diagnostics')}
              testID="mobile-web-shell-diagnostics"
              onPress={onDiagnostics}
            />
          ) : null}
          {onBackToHosts ? (
            <Button
              variant="tertiary"
              size="sm"
              label={t('components.protocolBlockScreen.backToHosts', 'Back to hosts')}
              testID="mobile-web-shell-back-to-hosts"
              onPress={onBackToHosts}
            />
          ) : null}
        </View>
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
          <Text
            variant="subhead"
            tone="muted"
            className="mt-3 text-center"
            testID="mobile-web-shell-offline"
          >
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
