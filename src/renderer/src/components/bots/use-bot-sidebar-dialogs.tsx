import { useState } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { BotFolderDialogs, type BotFolderDialogState } from './BotFolderDialogs'
import { BotGroupLinkRemoveDialog } from './BotGroupLinkRemoveDialog'
import { LazyBotCreationDialog, LazyBotGroupMembersDialog } from './lazy-bot-dialogs'

export function useBotSidebarDialogs(onOpenBot: () => void, availableBots?: readonly Bot[]) {
  const [creation, setCreation] = useState<'new' | 'import' | null>(null)
  const [editingGroup, setEditingGroup] = useState<
    BotGroup | { creating: true; initialMembers?: readonly Bot[] } | null
  >(null)
  const [removingLink, setRemovingLink] = useState<{ group: BotGroup; bot: Bot } | null>(null)
  const [folderDialog, setFolderDialog] = useState<BotFolderDialogState | null>(null)
  const creatingGroup = editingGroup !== null && 'creating' in editingGroup
  const dialogs = (
    <>
      {creation ? (
        <LazyBotCreationDialog
          mode={creation}
          onClose={() => setCreation(null)}
          onCreated={onOpenBot}
          onImport={() => setCreation('import')}
        />
      ) : null}
      {folderDialog ? (
        <BotFolderDialogs state={folderDialog} onClose={() => setFolderDialog(null)} />
      ) : null}
      {removingLink ? (
        <BotGroupLinkRemoveDialog
          open
          group={removingLink.group}
          bot={removingLink.bot}
          onOpenChange={(open) => {
            if (!open) {
              setRemovingLink(null)
            }
          }}
        />
      ) : null}
      {editingGroup ? (
        <LazyBotGroupMembersDialog
          group={creatingGroup ? undefined : editingGroup}
          initialMembers={creatingGroup ? editingGroup.initialMembers : undefined}
          availableBots={creatingGroup ? availableBots : undefined}
          onClose={() => setEditingGroup(null)}
        />
      ) : null}
    </>
  )
  return {
    busy: Boolean(creation || editingGroup || folderDialog || removingLink),
    dialogs,
    setCreation,
    setEditingGroup,
    removeLink: (group: BotGroup, bot: Bot) => setRemovingLink({ group, bot }),
    setFolderDialog
  }
}
