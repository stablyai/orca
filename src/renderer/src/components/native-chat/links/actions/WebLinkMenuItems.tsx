import { Copy, ExternalLink, Globe, PanelsTopLeft } from 'lucide-react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function WebLinkMenuItems({
  url,
  openBrowser,
  openExternal
}: {
  url: string
  openExternal?: () => void | Promise<void>
  openBrowser?: (background: boolean) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
    return null
  }
  const host = new URL(url).host
  function open(background: boolean): void {
    if (openBrowser) {
      openBrowser(background)
    } else {
      openAppHttpLink(url, {
        forceInApp: true,
        background
      })
    }
  }
  async function external(): Promise<void> {
    if (
      await confirm({
        title: t(
          'auto.components.browserPane.workspaceDoc.externalLinkTitle',
          'Open link to {{host}}?',
          { host }
        ),
        description: url,
        descriptionClassName: 'break-all font-mono text-xs',
        confirmLabel: t(
          'auto.components.browserPane.workspaceDoc.externalLinkConfirm',
          'Open link'
        ),
        cancelLabel: t('auto.components.browserPane.workspaceDoc.externalLinkCancel', 'Cancel'),
        initialFocus: 'cancel'
      })
    ) {
      await (openExternal ? openExternal() : openSystemHttpLink(url))
    }
  }
  return (
    <>
      <DropdownMenuItem onSelect={() => open(false)}>
        <Globe />
        {t('webLink.open', 'Open in Orca Browser')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => open(true)}>
        <PanelsTopLeft />
        {t('webLink.background', 'Open in Background Tab')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void external()}>
        <ExternalLink />
        {t('webLink.external', 'Open in External Browser…')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void window.api.ui.writeClipboardText(url).catch(() => {})}>
        <Copy />
        {t('webLink.copy', 'Copy Link Address')}
      </DropdownMenuItem>
    </>
  )
}
