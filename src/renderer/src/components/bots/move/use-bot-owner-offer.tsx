// The line above the message box of a shared bot whose owner asks this person to be the owner. A yes moves the
// bot to this computer.
import { toast } from 'sonner'
import { NativeChatActionButton } from '@/components/native-chat/composer/controls/NativeChatActionButton'
import type { NativeChatComposerNotice } from '@/components/native-chat/composer/controls/native-chat-composer-notice'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { botTarget, ownBotHost } from '@/lib/bot-hosts'
import { readComputerName } from '@/runtime/hosts/display/computer-name'
import type { Bot } from '#shared/bot-types'
import { errorMessage } from '#shared/errors/error-message'
import { endBotOwnerAsk } from '../team-share/bot-team-share-rpc'
import { staysWithOwner } from './bot-move-needs'
import { firstNameOf } from './bot-move-words'
import { startBotMove } from './start-bot-move'
import { useMovesBots } from './use-moves-bots'

function staysText(t: Translate, owner: string, files: readonly string[] | null): string {
  const [file] = files ?? []
  if (!files || !file) {
    // Files that nobody could name yet are named at the end.
    return t('bots.move.beOwner.staysSignIns', '{{owner}}’s sign-ins stay with {{owner}}.', {
      owner
    })
  }
  return files.length === 1
    ? t('bots.move.beOwner.staysFile', '{{owner}}’s sign-ins and {{file}} stay with {{owner}}.', {
        owner,
        file
      })
    : t(
        'bots.move.beOwner.staysFiles',
        '{{owner}}’s sign-ins and {{count}} files stay with {{owner}}.',
        { owner, count: files.length }
      )
}

/** Offers being answered, so a second click does nothing. */
const underWay = new Set<string>()

export function useBotOwnerOfferNotice(bot: Bot | null): NativeChatComposerNotice | null {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const movesHere = useMovesBots()
  const viewer = bot?.shareViewer
  const offer = viewer?.ownerOffer
  if (!bot || !viewer || !offer || !movesHere) {
    return null
  }
  const from = botTarget(bot)
  if (from.kind !== 'environment') {
    return null
  }
  const owner = viewer.ownerName ?? t('bots.teamShare.owner', 'Owner')
  const firstName = firstNameOf(owner)
  const accept = async () => {
    const [sourceLabel, targetLabel, stays] = await Promise.all([
      readComputerName(from),
      readComputerName(ownBotHost().target),
      staysWithOwner(from, bot.id, offer)
    ])
    if (stays === 'over' || !underWay.has(offer.id)) {
      return
    }
    const confirmed = await confirm({
      title: t('bots.move.beOwner.title', 'Be the owner of {{name}}?', { name: bot.name }),
      description: [
        t(
          'bots.move.beOwner.comes',
          '{{name}} moves to this computer with its chats, memory and automations.',
          { name: bot.name }
        ),
        staysText(t, firstName, stays)
      ].join(' '),
      confirmLabel: t('bots.move.beOwner.accept', 'Accept')
    })
    if (confirmed) {
      const { installationId, ...rest } = offer
      await startBotMove(t, bot.name, {
        botId: bot.id,
        from: from.environmentId,
        to: null,
        installationId,
        sourceLabel,
        targetLabel,
        offer: { ...rest, ownerName: owner }
      })
    }
  }
  const failed = (error: unknown) => void toast.error(errorMessage(error))
  return {
    key: 'bot-owner-offer',
    kind: 'move',
    text: t('bots.move.beOwner.line', '{{owner}} asks you to be the owner of this bot.', {
      owner: firstName
    }),
    action: {
      label: t('bots.move.beOwner.accept', 'Accept'),
      onClick: () => {
        if (!underWay.has(offer.id)) {
          underWay.add(offer.id)
          void accept()
            .catch(failed)
            .finally(() => underWay.delete(offer.id))
        }
      },
      status: (
        <NativeChatActionButton
          label={t('bots.move.beOwner.decline', 'Decline')}
          onClick={() => {
            underWay.delete(offer.id)
            void endBotOwnerAsk(bot, offer.id).catch(failed)
          }}
        />
      )
    }
  }
}
