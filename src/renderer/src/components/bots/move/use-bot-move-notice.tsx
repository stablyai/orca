// The line above the message box in every chat of a bot that is moving, that couldn't, or that
// left something behind.
import { useState } from 'react'
import { NativeChatActionButton } from '@/components/native-chat/composer/controls/NativeChatActionButton'
import type { NativeChatComposerNotice } from '@/components/native-chat/composer/controls/native-chat-composer-notice'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { toast } from 'sonner'
import { useBotForChat, type BotChatHome } from '@/lib/bots/workspaces/bot-workspace'
import { botErrorMessage } from '../core/bot-presentation'
import { useMovesBots } from './use-moves-bots'
import { canCancelBotMove, cancelBotMove, useBotMoveRun } from './bot-move-runs'
import { botMovedText, botMoveNotes, botMovePhaseText, botMoveStayedText } from './bot-move-words'
import { startBotMove } from './start-bot-move'
import { useBotOwnerOfferNotice } from './use-bot-owner-offer'

/** By home, as every chat in it moves: also one that isn't listed as the bot's own. */
export function useBotMoveNotice(home: BotChatHome | null): NativeChatComposerNotice | null {
  const t = useTranslate()
  const bot = useBotForChat(home)
  const run = useBotMoveRun(bot, useMovesBots())
  const [openedRun, setOpenedRun] = useState<string>()
  const ownerOffer = useBotOwnerOfferNotice(bot)
  if (!bot || !run) {
    return ownerOffer
  }
  const { progress, run: id, ...params } = run
  const details = openedRun === id
  const putAway = () => void cancelBotMove(run)
  const notice = { key: 'bot-move', kind: 'move' } as const
  if ('phase' in progress) {
    const cancel = { label: t('bots.move.stop', 'Cancel'), onClick: putAway }
    return {
      ...notice,
      text: botMovePhaseText(t, bot.name, run, progress.phase),
      ...(!canCancelBotMove(progress)
        ? {}
        : progress.phase === 'paused'
          ? {
              action: {
                ...cancel,
                status: (
                  <NativeChatActionButton
                    label={t('bots.move.resume', 'Resume')}
                    onClick={() => {
                      updateBot(bot, { paused: false }).catch((error: unknown) =>
                        toast.error(botErrorMessage(error))
                      )
                    }}
                  />
                )
              }
            }
          : { action: cancel })
    }
  }
  if (progress.result === 'moved') {
    return {
      ...notice,
      text: `${botMovedText(t, bot.name, run)} ${botMoveNotes(t, run, progress)}`,
      action: { label: t('bots.move.done.ok', 'OK'), onClick: putAway }
    }
  }
  const { offer } = params
  const asked = bot.shareViewer?.ownerOffer?.id
  if (offer && (progress.reason === 'cancelled' || asked !== offer.id)) {
    // Asked anew, that is what counts.
    return (
      (asked !== offer.id && ownerOffer) || {
        ...notice,
        text: t('bots.move.beOwner.takenBack', '{{owner}} took it back.', {
          owner: offer.ownerName.split(/\s+/)[0]
        }),
        action: { label: t('bots.move.done.ok', 'OK'), onClick: putAway }
      }
    )
  }
  const { text, known } = botMoveStayedText(t, bot.name, run, progress)
  const why = known ? undefined : [progress.reason, progress.detail].filter(Boolean).join(': ')
  return {
    ...notice,
    text,
    ...(details && why ? { errorText: why } : {}),
    action: {
      label: t('bots.move.keepHere', 'Keep it here'),
      onClick: putAway,
      status: (
        <>
          {why && !details ? (
            <NativeChatActionButton
              label={t('bots.move.details', 'Details')}
              onClick={() => setOpenedRun(id)}
            />
          ) : null}
          <NativeChatActionButton
            label={t('bots.move.tryAgain', 'Try again')}
            onClick={() => void startBotMove(t, bot.name, params)}
          />
        </>
      )
    }
  }
}
