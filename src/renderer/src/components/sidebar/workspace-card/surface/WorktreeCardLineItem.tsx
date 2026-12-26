import React from 'react'
import { ListChecks } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { BotWorkspaceItem } from '#shared/bots/chat-tree/bot-chat-tree'

/** The item a bot's worker serves, as a tag before the name: Home's Items icon and its number. */
export function WorktreeCardLineItem({ item }: { item: BotWorkspaceItem }): React.JSX.Element {
  const t = useTranslate()
  const values = { number: item.number, title: item.title }
  return (
    <span
      role="img"
      aria-label={t('bots.workers.itemBelongs', 'Belongs to item {{number}}: {{title}}', values)}
      title={t('bots.workers.itemLine', 'Item #{{number}} · {{title}}', values)}
      data-worktree-card-line-item=""
      // A minimum width, so names start in one column for one- and two-digit numbers.
      className="inline-flex h-4 min-w-9 shrink-0 items-center justify-center gap-0.5 rounded-sm bg-muted-foreground/12 px-1 text-2xs font-medium whitespace-nowrap text-muted-foreground tabular-nums"
    >
      <ListChecks className="size-3" aria-hidden="true" />
      {item.number}
    </span>
  )
}
