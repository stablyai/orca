import React from 'react'
import { FolderInput, FolderMinus, FolderPlus } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  nextTabFolderName,
  readTabFolderMenuTarget,
  requestTabFolderRename,
  sendTabFolderCommand
} from './tab-folder-commands'

/** A tab's folder actions: into a new folder, into another of its group's folders, or out of its own. */
export function TabFolderMenuSection({
  unifiedTabId,
  groupId,
  isPinned
}: {
  unifiedTabId: string
  groupId: string
  isPinned: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  // Read once as the menu opens; main's next frame redraws the strip, not this menu.
  const target = readTabFolderMenuTarget(unifiedTabId, groupId)
  if (!target || isPinned) {
    return null
  }
  const { worktreeId, group, folder } = target
  const others = (group.folders ?? []).filter((entry) => entry !== folder)
  const addToNew = (): void => {
    const id = createNonSecureContextUuid()
    requestTabFolderRename(id)
    sendTabFolderCommand(worktreeId, {
      type: 'setTabFolder',
      tabIds: [unifiedTabId],
      folder: { id, name: nextTabFolderName(group) }
    })
  }
  return (
    <>
      <ContextMenuItem onSelect={addToNew}>
        <FolderPlus className="size-3.5 shrink-0" />
        {t('components.tab.bar.TabFolder.addToNew', 'Add Tab to New Group')}
      </ContextMenuItem>
      {others.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger className="[&>svg:last-child]:size-3.5">
            <FolderInput className="size-3.5 shrink-0" />
            {t('components.tab.bar.TabFolder.addTo', 'Add Tab to Group')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent
            animation="none"
            className="max-w-[calc(100vw-1rem)] whitespace-nowrap"
          >
            {others.map((entry) => (
              <ContextMenuItem
                key={entry.id}
                onSelect={() =>
                  sendTabFolderCommand(worktreeId, {
                    type: 'setTabFolder',
                    tabIds: [unifiedTabId],
                    folder: { id: entry.id }
                  })
                }
              >
                <span className="max-w-64 truncate">{entry.name}</span>
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      {folder ? (
        <ContextMenuItem
          onSelect={() =>
            sendTabFolderCommand(worktreeId, {
              type: 'setTabFolder',
              tabIds: [unifiedTabId],
              folder: null
            })
          }
        >
          <FolderMinus className="size-3.5 shrink-0" />
          {t('components.tab.bar.TabFolder.remove', 'Remove Tab from Group')}
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
    </>
  )
}
