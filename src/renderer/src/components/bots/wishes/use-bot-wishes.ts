// The wishes for a bot's soul or memory that this window's person may decide, and one of them as its page
// shows it.
import { useCallback, useEffect, useState } from 'react'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { hasErrorCode } from '#shared/errors/errno-code'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { Bot } from '#shared/bot-types'
import type { BotWish, BotWishPage } from '#shared/bots/wishes/bot-wish'
import { createBotHostRead, useBotHostRead } from '../hosts/use-bot-host-read'
import { NewestAnswer } from '../team-share/newest-answer'

const NO_WISHES: readonly BotWish[] = []

/** An older host keeps none, and somebody who may not decide has none: either may say forbidden. */
export const isBotWishGone = (error: unknown): boolean =>
  isMethodMissing(error, HOSTS_BEFORE.v1_4_330) ||
  hasErrorCode(error, 'not_found') ||
  hasErrorCode(error, 'forbidden')

const botWishesRead = createBotHostRead<readonly BotWish[]>(
  'bots.wishes.list',
  (result) => result,
  'Failed to read requests for a bot:',
  ['access'],
  0,
  false,
  {
    partsOf: () => null,
    maxParts: 0,
    load: (bot) =>
      callBotRpc(bot, 'bots.wishes.list', { botId: bot.id }).catch((error: unknown) => {
        if (isBotWishGone(error)) {
          return NO_WISHES
        }
        throw error
      })
  }
)

export const useBotWishes = (bot: Bot | null): readonly BotWish[] =>
  useBotHostRead(botWishesRead, bot) ?? NO_WISHES

export const readBotWishes = (bot: BotRef): readonly BotWish[] =>
  botWishesRead.snapshot(botRefKey(bot)) ?? NO_WISHES

type BotWishRead = { page: BotWishPage | null; error: unknown; refresh: () => Promise<void> }

export function useBotWishPage({ id: botId, hostId }: BotRef, id: string): BotWishRead {
  const [read, setRead] = useState<Pick<BotWishRead, 'page' | 'error'>>({ page: null, error: null })
  const [answers] = useState(() => new NewestAnswer())
  const refresh = useCallback(() => {
    const mayShow = answers.ask()
    return callBotRpc({ hostId }, 'bots.wishes.show', { botId, id }).then(
      (page) => {
        if (mayShow()) {
          setRead({ page, error: null })
        }
      },
      (error: unknown) => {
        if (mayShow()) {
          // Out of reach is not gone: what was read stays.
          setRead((now) => ({ page: isBotWishGone(error) ? null : now.page, error }))
        }
      }
    )
  }, [answers, hostId, botId, id])
  useEffect(() => {
    void refresh()
    return onBotsChanged(() => void refresh(), hostId, { kinds: ['access'], botId })
  }, [refresh, hostId, botId])
  return { ...read, refresh }
}
