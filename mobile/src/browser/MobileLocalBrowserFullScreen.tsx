import { useCallback, useEffect, useState } from 'react'
import { Text } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileLocalBrowserNetwork } from '../storage/preferences'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileBrowserViewMode } from './screencast/browser-screencast-request-parameters'
import { MobileBrowserFullScreenFrame } from './MobileBrowserFullScreenFrame'
import { MobileLocalBrowser } from './MobileLocalBrowser'
import { MobileLocalBrowserToast } from './MobileLocalBrowserToast'
import type { MobileBrowserLocalTunnel } from './use-mobile-browser-local-tunnel'

type Props = {
  client: RpcClient
  hostId: string
  worktreeId: string
  url: string
  network?: MobileLocalBrowserNetwork
  viewMode: MobileBrowserViewMode
  tunnel?: MobileBrowserLocalTunnel
  onViewModeChange?: (viewMode: MobileBrowserViewMode) => void
  onNetworkChange?: (network: MobileLocalBrowserNetwork) => void
  onUrlChange?: (url: string) => void
  // Leaving full screen hands back the page the view was on.
  onClose: (url: string) => void
  onStreamFromHost: () => void
}

/** A phone-drawn tab over the whole screen. */
export function MobileLocalBrowserFullScreen({
  client,
  hostId,
  worktreeId,
  url,
  network,
  viewMode,
  tunnel,
  onViewModeChange,
  onNetworkChange,
  onUrlChange,
  onClose,
  onStreamFromHost
}: Props): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [toast, setToast] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [currentUrl, setCurrentUrl] = useState(url)
  // A new url prop is the host's first address for a view still blank; it reopens the view there.
  useEffect(() => setCurrentUrl(url), [url])
  const close = (): void => onClose(currentUrl)
  const dismissToast = useCallback(() => setToast(null), [])
  const closeHint = t('browser.localPane.leaveFullScreen', 'Leave full screen')
  return (
    <MobileBrowserFullScreenFrame onRequestClose={close}>
      {failure === null ? (
        <MobileLocalBrowser
          key={url}
          client={client}
          hostId={hostId}
          worktreeId={worktreeId}
          initialUrl={url}
          initialNetwork={network}
          initialViewMode={viewMode}
          tunnel={tunnel}
          onViewModeChange={onViewModeChange}
          onNetworkChange={onNetworkChange}
          fullScreen={{ active: true, onToggle: close }}
          pending={
            <Text
              style={styles.status}
              onPress={close}
              accessibilityRole="button"
              accessibilityHint={closeHint}
            >
              {t('browser.shellLocal.starting', 'Connecting through the host…')}
            </Text>
          }
          onStreamFromHost={onStreamFromHost}
          onHostTunnelFailed={setFailure}
          onUrlChange={(next) => {
            setCurrentUrl(next)
            onUrlChange?.(next)
          }}
          onToast={setToast}
        />
      ) : (
        <Text
          style={styles.status}
          onPress={close}
          accessibilityRole="button"
          accessibilityHint={closeHint}
        >
          {t('browser.shellLocal.failed', 'Could not draw the page here: {{reason}}', {
            reason: failure
          })}
        </Text>
      )}
      <MobileLocalBrowserToast message={toast} onDismiss={dismissToast} />
    </MobileBrowserFullScreenFrame>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  status: {
    margin: 24,
    color: colors.textSecondary
  }
}))
