import { ExternalLink } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { openSshRoutedUrlInSystemBrowser } from '@/lib/workspace-ports/forwarded-url-system-browser-open'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { useOpenableBrowserTabUrl } from './use-browser-tab-openable-url'

/** Mounted only while the tab menu is open; opens what the page's own menus open for its network. */
export function BrowserTabOpenExternallyItem({
  tab,
  onOpen
}: {
  tab: BrowserWorkspace
  onOpen: (url: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { url: externalUrl, sshRouted, sshPortForwards } = useOpenableBrowserTabUrl(tab)
  return (
    <ContextMenuItem
      onSelect={() => {
        if (!externalUrl) {
          return
        }
        if (sshRouted) {
          openSshRoutedUrlInSystemBrowser(externalUrl, sshPortForwards)
        } else {
          onOpen(externalUrl)
        }
      }}
      disabled={!externalUrl}
    >
      <ExternalLink className="size-3.5" />
      {t('auto.components.tab.bar.BrowserTab.6e0bc8f3a8', 'Open In Browser')}
    </ContextMenuItem>
  )
}
