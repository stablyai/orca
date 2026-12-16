// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'

export function botChatDeletionCopy(t: Translate): { title: string; detail: string } {
  return {
    title: t('settings.bots.allowChatDeletion', 'Allow chat deletion'),
    detail: t(
      'settings.bots.allowChatDeletionDetail',
      'Let this bot permanently delete its own inactive side chats without asking you.'
    )
  }
}
