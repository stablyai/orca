import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

/** A consented web link clicked in a plugin's Link or Markdown link follows the link setting. */
export function registerPluginLinkIpcBridge(unsubs: (() => void)[]): void {
  const onOpenHttpLink = window.api?.plugins?.onOpenHttpLink
  if (!onOpenHttpLink) {
    return
  }
  unsubs.push(
    onOpenHttpLink(({ url, click }) => {
      openAppHttpLink(url, { localSource: true, event: click })
    })
  )
}
