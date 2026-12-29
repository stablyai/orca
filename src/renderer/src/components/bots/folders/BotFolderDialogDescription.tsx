import { DialogDescription } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { FolderAction } from './BotFolderMenu'

export function BotFolderDialogDescription({
  kind,
  name,
  moving,
  holdsChats
}: {
  kind: FolderAction['kind']
  name: string
  /** How many entries the action moves. */
  moving: number
  holdsChats: boolean
}) {
  const t = useTranslate()
  return (
    <DialogDescription
      className={kind === 'add' || kind === 'icon' || kind === 'rename' ? 'sr-only' : 'break-words'}
    >
      {kind === 'icon' || (kind === 'rename' && holdsChats)
        ? name
        : kind === 'delete' && holdsChats
          ? t(
              'bots.chatFolders.keep',
              'Delete “{{name}}”? No chat is deleted. Chats with a closed tab stay in the Chats panel.',
              { name }
            )
          : kind === 'delete'
            ? t(
                'bots.folders.keep',
                'Delete “{{name}}”? Bots and group chats return to the top level. All conversations are kept.',
                { name }
              )
            : kind === 'add'
              ? t('bots.folders.moveInto', 'Move the selected entries into “{{name}}”.', {
                  name
                })
              : kind === 'new' && moving
                ? t('bots.folders.moveCount', 'Move selection into a new folder ({{count}}).', {
                    count: moving
                  })
                : t(
                    'bots.folders.explain',
                    'Keep related bots and group chats together in your sidebar.'
                  )}
    </DialogDescription>
  )
}
