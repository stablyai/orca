import { useState } from 'react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useCustomBrowserActions } from '@/components/link-actions/use-custom-browser-actions'
import { useTranslate } from '@/i18n/use-translate'
import {
  openOwnedHttpLink,
  type HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'
import { isLoopbackHttpUrl } from '../../../../../../shared/workspace/ports/localhost-worktree-labels'

export function MarkdownBrowserMenu({
  url,
  sourceOwner,
  worktreeId,
  children
}: {
  url: string
  sourceOwner: HttpLinkSourceOwner
  worktreeId: string | null
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const actions = useCustomBrowserActions(
    open &&
      sourceOwner.kind !== 'unknown' &&
      (sourceOwner.kind === 'local' || !isLoopbackHttpUrl(url))
      ? url
      : undefined
  )
  const t = useTranslate()
  return (
    <ContextMenu onOpenChange={setOpen}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={() =>
            openOwnedHttpLink(url, { worktreeId, sourceOwner, forceSystemBrowser: true })
          }
        >
          {t(
            'auto.components.terminal.pane.TerminalLinkActionPopover.systemBrowser',
            'System Browser'
          )}
        </ContextMenuItem>
        {worktreeId ? (
          <ContextMenuItem
            onSelect={() =>
              openOwnedHttpLink(url, {
                worktreeId,
                sourceOwner,
                forceInApp: true,
                allowRemoteInApp: true
              })
            }
          >
            {t(
              'auto.components.terminal.pane.TerminalLinkActionPopover.orcaBrowser',
              'Orca Browser'
            )}
          </ContextMenuItem>
        ) : null}
        {actions.length ? (
          <ContextMenuSub>
            <ContextMenuSubTrigger>{t('browser.custom.openIn', 'Open in…')}</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {actions.map((action) => (
                <ContextMenuItem key={action.id} onSelect={action.run}>
                  {action.label}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
}
