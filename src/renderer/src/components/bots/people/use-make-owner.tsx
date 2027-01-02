// "Make owner" on a person of a bot's People list: asks before, and then that person. They say yes or no in
// their own Orca (../move/use-bot-owner-offer.tsx).
import { UserCheck, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { Bot } from '#shared/bot-types'
import { errorMessage } from '#shared/errors/error-message'
import { askBotOwner, endBotOwnerAsk } from '../team-share/bot-team-share-rpc'
import type { PersonAction } from './BotPersonRow'

const failed = (error: unknown) => void toast.error(errorMessage(error))

/** How it stands with the offer to this person, beside their name. */
export function offerText(t: Translate, { nextOwner }: Bot, accountId: string): string | null {
  switch (accountId) {
    case nextOwner?.asked:
      return t('bots.people.askedOwner', 'Invited to be owner')
    case nextOwner?.declined:
      return t('bots.people.declinedOwner', 'Declined to be owner')
    default:
      return null
  }
}

/** Empty on anybody's list but the owner's, and for a person who can't be asked. */
export function useMakeOwner(
  bot: Bot
): (person: { accountId: string; shareId?: string; name: string }) => PersonAction[] {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return ({ accountId, shareId, name }) => {
    const { canAsk, asked, offerId } = bot.nextOwner ?? {}
    if (offerId && asked === accountId) {
      return [
        {
          key: 'take-back',
          label: t('bots.people.takeBack', 'Take back'),
          icon: <Undo2 />,
          onSelect: () => void endBotOwnerAsk(bot, offerId).catch(failed)
        }
      ]
    }
    if (!canAsk || !shareId) {
      return []
    }
    const firstName = name.trim().split(/\s+/)[0] || name
    const ask = async () => {
      const confirmed = await confirm({
        title: t('bots.people.makeOwner.title', 'Make {{name}} the owner of {{bot}}?', {
          name: firstName,
          bot: bot.name
        }),
        description: t(
          'bots.people.makeOwner.body',
          'Once {{name}} says yes, {{bot}} moves to {{name}}’s computer with its memory and all its chats. You won’t have it anymore.',
          { name: firstName, bot: bot.name }
        ),
        confirmLabel: t('bots.people.makeOwner.confirm', 'Ask {{name}}', { name: firstName })
      })
      await (confirmed && askBotOwner(bot, shareId, offerId))
    }
    return [
      {
        key: 'make-owner',
        label: t('bots.people.makeOwner.menu', 'Make owner…'),
        icon: <UserCheck />,
        onSelect: () => void ask().catch(failed)
      }
    ]
  }
}
