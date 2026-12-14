import { AppWindow, Copy, ExternalLink, Globe } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { httpLinkDestinationLabel } from '@/lib/browser/navigation/http-link-destinations'
import { useAppStore } from '@/store'
import type { InstalledBrowser } from '../../../../shared/shell/opening/external-browser-types'
import type { ExternalLinkMenuTarget } from './external-link-menu-model'

const NO_BROWSERS: InstalledBrowser[] = []

function openInLabel(browser: string, t: Translate): string {
  return t('components.linkActions.openInBrowser', 'Open in {{browser}}', { browser })
}

/** Also subscribes to the configured browser so the external-default row relabels when it changes. */
export function useLinkMenuInstalledBrowsers(): InstalledBrowser[] {
  useAppStore((state) => state.settings?.externalBrowserId)
  return useAppStore((state) => state.installedBrowsers) ?? NO_BROWSERS
}

/** The shared right-click link section for DropdownMenu-based surfaces. */
export function ExternalLinkMenuItems({
  target
}: {
  target: ExternalLinkMenuTarget
}): React.JSX.Element {
  const t = useTranslate()
  const browsers = useLinkMenuInstalledBrowsers()
  return (
    <>
      {target.canOpenInOrca ? (
        <DropdownMenuItem onSelect={() => target.open('orca')}>
          <Globe />
          {openInLabel(httpLinkDestinationLabel('orca', t), t)}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={() => target.open('system')}>
        <ExternalLink />
        {openInLabel(httpLinkDestinationLabel('system', t), t)}
      </DropdownMenuItem>
      <ExternalLinkOpenInSubmenu
        browsers={browsers}
        onOpen={(browserId) => target.open('system', browserId)}
      />
      <DropdownMenuItem
        onSelect={() => {
          // Best-effort like other menu copies: the clipboard can reject when unfocused.
          window.api.ui.writeClipboardText(target.url).catch(() => {})
        }}
      >
        <Copy />
        {t('auto.components.terminal.pane.TerminalLinkActionPopover.copyLink', 'Copy link')}
      </DropdownMenuItem>
    </>
  )
}

/** "Open in ▸ <browser>" for one link; renders nothing when no browser can be chosen. */
export function ExternalLinkOpenInSubmenu({
  browsers,
  onOpen
}: {
  browsers: readonly InstalledBrowser[]
  onOpen: (browserId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (browsers.length === 0) {
    return null
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <AppWindow />
        {t('components.linkActions.openInSubmenu', 'Open in')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {browsers.map((browser) => (
          <DropdownMenuItem key={browser.id} onSelect={() => onOpen(browser.id)}>
            {browser.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
