import { Copy, ExternalLink, FolderOpen, Link2 } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { TerminalContextMenuLinkTarget } from './terminal-context-menu-link-target'

type TerminalContextMenuLinkActionsProps = {
  linkTarget: TerminalContextMenuLinkTarget
  onOpenLinkTarget?: () => void
  onCopyLinkTarget?: () => void
  onRevealLinkTarget?: () => void
}

/** Link/path actions shown at the top of the terminal context menu (#9279). */
export function TerminalContextMenuLinkActions({
  linkTarget,
  onOpenLinkTarget,
  onCopyLinkTarget,
  onRevealLinkTarget
}: TerminalContextMenuLinkActionsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <DropdownMenuItem onSelect={onOpenLinkTarget}>
        {linkTarget.kind === 'http' ? <ExternalLink /> : <Link2 />}
        {linkTarget.kind === 'http'
          ? t('auto.components.terminal.pane.TerminalLinkActionPopover.openLink', 'Open link')
          : t('auto.components.terminal.pane.TerminalLinkActionPopover.openFile', 'Open file')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onCopyLinkTarget}>
        <Copy />
        {linkTarget.kind === 'http'
          ? t('auto.components.terminal.pane.TerminalLinkActionPopover.copyLink', 'Copy link')
          : t('auto.components.editor.EditorPanelHeader.7c08a1f990', 'Copy Path')}
      </DropdownMenuItem>
      {linkTarget.kind === 'file' && onRevealLinkTarget ? (
        <DropdownMenuItem onSelect={onRevealLinkTarget}>
          <FolderOpen />
          {t(
            'auto.components.settings.KeybindingsFileActions.c322555264',
            'Reveal in file manager'
          )}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
    </>
  )
}
