import { useState } from 'react'
import { Copy, ExternalLink, Globe } from 'lucide-react-native'
import { ActionSheetModal, type ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { openExternalLink } from '../../platform/external-links/external-link'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBrowserBinaryScreencastGrant } from '../screencast/use-browser-binary-screencast-grant'
import { isHostLocalBrowserUrl, phoneOpenableBrowserUrl } from './phone-openable-browser-url'

// Choices for a tapped web link: Orca's browser on the host, the phone's browser (public URLs only), or the clipboard.
export function MobileLinkActionSheet(props: {
  url: string
  // Called once the sheet has slid away; the URL stays on screen until then.
  onClose: () => void
  // Absent where an Orca browser tab cannot open (a host without streaming, or an older one in the Floating Workspace).
  openInOrca?: (url: string) => void
}): React.JSX.Element {
  const { url, onClose, openInOrca } = props
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const binaryScreencastGranted = useBrowserBinaryScreencastGrant()
  const [visible, setVisible] = useState(true)
  const [copied, setCopied] = useState(false)
  const externalUrl = phoneOpenableBrowserUrl(url)
  const hostLocal = !externalUrl && isHostLocalBrowserUrl(url)
  const actions: ActionSheetAction[] = []
  if (openInOrca) {
    actions.push({
      id: 'openInOrca',
      label: t('session.linkActionSheet.openInOrca', 'Open in Orca browser'),
      icon: Globe,
      closeBeforePress: true,
      onPress: () => openInOrca(url)
    })
  }
  if (externalUrl) {
    actions.push({
      // The phone's default browser, whichever the person set (never offered for host-local/loopback URLs).
      id: 'openInBrowser',
      label: t('session.linkActionSheet.openInBrowser', 'Open in system browser'),
      icon: ExternalLink,
      closeBeforePress: true,
      onPress: () => void openExternalLink(externalUrl)
    })
  }
  actions.push({
    id: 'copyLink',
    label: copied
      ? t('common.copied', 'Copied')
      : t('session.linkActionSheet.copyLink', 'Copy link'),
    icon: Copy,
    onPress: () => {
      void clipboard.writeText(url).then(
        () => setCopied(true),
        () => triggerError()
      )
    }
  })
  const blockedLocalMessage =
    hostLocal && !openInOrca
      ? !binaryScreencastGranted
        ? t('browser.stream.updateApp', 'Update the Orca app to stream browser tabs here.')
        : t(
            'session.linkActionSheet.localhostUnavailable',
            "This localhost link runs on your computer and can't open while host browser streaming is unavailable."
          )
      : undefined
  return (
    <ActionSheetModal
      visible={visible}
      title={url}
      message={blockedLocalMessage}
      actions={actions}
      onClose={() => setVisible(false)}
      onAfterClose={onClose}
    />
  )
}
