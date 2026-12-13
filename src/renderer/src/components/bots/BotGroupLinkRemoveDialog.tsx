import React from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  canRemoveSidebarGroupMember,
  changeSidebarGroupMembership
} from './bot-sidebar-group-membership'
import { botErrorText } from './bot-presentation'
import { useBotFolderSave } from './use-bot-folder-save'

/** Removes only this group chat's link; the bot, its other groups and its folders stay. */
export function BotGroupLinkRemoveDialog({
  open,
  group,
  bot,
  onOpenChange
}: {
  open: boolean
  group: BotGroup
  bot: Bot
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { save, saving, error } = useBotFolderSave(onOpenChange)
  const canRemove = canRemoveSidebarGroupMember(group, bot)
  const removeLink = async (): Promise<void> => {
    await changeSidebarGroupMembership(group, bot, false)
    toast.success(
      t('bots.groups.removedLinkToast', 'Removed {{name}} from “{{group}}”', {
        name: bot.name,
        group: group.name
      }),
      {
        action: {
          label: t('bots.groups.undoRemoveLink', 'Undo'),
          onClick: () => {
            void changeSidebarGroupMembership(group, bot, true).catch((error: unknown) =>
              toast.error(botErrorText(error))
            )
          }
        }
      }
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="compact" busy={saving}>
        <DialogHeader>
          <DialogTitle>{t('bots.groups.removeLinkTitle', 'Remove from group chat?')}</DialogTitle>
          <DialogDescription className="break-words">
            {t(
              'bots.groups.removeLinkDescription',
              'Remove {{name}} from “{{group}}”? This only ends its membership in this group chat; the bot, its other group chats and its folders are kept.',
              { name: bot.name, group: group.name }
            )}
          </DialogDescription>
        </DialogHeader>
        {!canRemove ? (
          <p role="alert" className="text-xs text-destructive">
            {t('bots.groups.keepHostBot', 'Keep at least one bot on the group’s computer.')}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || !canRemove}
            onClick={() => void save(removeLink)}
          >
            {t('bots.groups.removeLinkConfirm', 'Remove from group chat')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
