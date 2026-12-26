import type { ReactNode } from 'react'
import { Archive, ArchiveRestore, SquareArrowOutUpRight, Trash2 } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { SidebarThread } from '../thread-record'
import type { UnifiedThreadActions } from './unified-threads-store'

/** One menu for a thread wherever it is listed outside a workspace card's own agent rows. */
export function UnifiedThreadMenu({
  thread,
  actions,
  archived = false,
  archivable = true,
  removable = true,
  children
}: {
  thread: SidebarThread
  actions: UnifiedThreadActions
  archived?: boolean
  archivable?: boolean
  removable?: boolean
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => actions.open(thread)}>
          <SquareArrowOutUpRight />
          {thread.saved
            ? t('threads.reopenInNewTab', 'Open in a new tab')
            : t('components.sidebar.agentRowMenu.open', 'Open')}
        </ContextMenuItem>
        {archived ? (
          <ContextMenuItem onSelect={() => actions.restore(thread.paneKey)}>
            <ArchiveRestore />
            {t('threads.unarchive', 'Unarchive')}
          </ContextMenuItem>
        ) : (
          <ContextMenuItem disabled={!archivable} onSelect={() => actions.archive(thread.paneKey)}>
            <Archive />
            {t('threads.archive', 'Archive')}
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          disabled={!removable}
          onSelect={() => actions.remove(thread)}
        >
          <Trash2 />
          {t('threads.delete', 'Delete thread')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
