import React from 'react'
import type { Bot } from '#shared/bot-types'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { useTranslate } from '@/i18n/use-translate'

/** The owning bot's avatar on a compact worker line nested under a bot group row. */
export function WorktreeCardLineBot({
  bot
}: {
  bot: Bot | null | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!bot) {
    return null
  }
  const label = t('bots.workspaces.madeBy', 'Made by {{name}}', { name: bot.name })
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-worktree-card-line-bot={bot.id}
      data-window-marker-avatar=""
      className="inline-flex shrink-0"
    >
      <BotAvatar bot={bot} className="size-4 rounded-sm text-3xs" />
    </span>
  )
}
