import { useLayoutEffect } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotNeedsYouCount, useBotNow } from './use-bot-now'

export type BotNowCounts = { needsYou: number; connectorsNeedingOwner: number }

export type BotNowProbeProps = {
  bot: Bot
  onCounts?: (bot: Bot, counts: BotNowCounts) => void
}

/** Reads a bot's Needs you for eager chrome, keeping the bot reads out of the boot graph. */
export default function BotNowProbe({ bot, onCounts }: BotNowProbeProps): null {
  const now = useBotNow(bot)
  // Publishes the count for the sidebar row and Cmd+J while mounted.
  const needsYou = useBotNeedsYouCount(bot, now)
  const connectorsNeedingOwner = now.needs.filter((need) => need.kind === 'connector').length
  // A layout effect lets the owner re-render with the count before the browser paints.
  useLayoutEffect(() => {
    onCounts?.(bot, { needsYou, connectorsNeedingOwner })
  }, [bot, needsYou, connectorsNeedingOwner, onCounts])
  return null
}
