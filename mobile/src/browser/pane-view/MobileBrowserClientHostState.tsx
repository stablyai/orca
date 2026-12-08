import { Laptop } from '../../components/icons/app-icons'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { openExternalLink } from '../../platform/external-links/external-link'
import { triggerError } from '../../platform/haptics/haptics'
import type { RuntimeMobileSessionBrowserClientHost } from '../../../../src/shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { phoneOpenableBrowserUrl } from '../link-open/phone-openable-browser-url'
import { isBlankBrowserUrl } from './browser-url'

/** A page drawn in a paired desktop's own browser, which the server can't stream to this phone. */
export function MobileBrowserClientHostState({
  clientHost,
  url,
  bottomInset,
  onToast
}: {
  clientHost: RuntimeMobileSessionBrowserClientHost
  url: string
  bottomInset: number
  onToast: (message: string, durationMs?: number) => void
}) {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const copyableUrl = isBlankBrowserUrl(url) ? null : url
  const externalUrl = phoneOpenableBrowserUrl(url)
  const device = clientHost.deviceName
  const title = clientHost.offline
    ? device
      ? t('browser.clientHost.offlineNamed', '{{device}} is offline', { device })
      : t('browser.clientHost.offline', 'The computer showing this page is offline')
    : device
      ? t('browser.clientHost.openOnNamed', 'Showing on {{device}}', { device })
      : t('browser.clientHost.openOn', 'Showing on another computer')
  const openAction = externalUrl
    ? {
        label: t('session.linkActionSheet.openInBrowser', 'Open in system browser'),
        onPress: () => void openExternalLink(externalUrl)
      }
    : null
  const copyAction = copyableUrl
    ? {
        label: t('session.linkActionSheet.copyLink', 'Copy link'),
        onPress: () => {
          void clipboard.writeText(copyableUrl).then(
            () => onToast(t('session.sheets.linkCopied', 'Link copied')),
            () => {
              triggerError()
              onToast(t('session.sheets.copyLinkFailed', "Couldn't copy link"), 1500)
            }
          )
        }
      }
    : null
  return (
    <MobileStateView
      icon={Laptop}
      title={title}
      message={externalUrl ?? url}
      action={openAction ?? copyAction}
      secondaryAction={openAction ? copyAction : null}
      bottomInset={bottomInset}
    />
  )
}
