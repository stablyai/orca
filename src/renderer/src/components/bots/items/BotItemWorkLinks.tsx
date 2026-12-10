// An item's PRs and issues on its question card and its Needs you row's card, so the work a question is
// about opens from where the question is read.
import { useSectionOnScreen } from '@/components/right-sidebar/source-control/panel/section-viewport-presence'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotItemLinkView } from '../../../../../shared/bots/bot-items'
import {
  BOT_ITEM_WORK_LINKS_SHOWN,
  botItemWorkLinks
} from '../../../../../shared/bots/bot-item-work-links'
import { BotItemGitHubChip } from './BotItemGitHubChip'
import { useBotItemOpenPrsFirst } from './use-bot-item-live-pr'

export function BotItemWorkLinks({
  links,
  className
}: {
  links: readonly BotItemLinkView[]
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  // As the item page's chips: a PR's state is looked up only once its chip is on screen.
  const [viewportRef, visible] = useSectionOnScreen('viewport')
  const [rows, noteState] = useBotItemOpenPrsFirst(
    botItemWorkLinks(links),
    BOT_ITEM_WORK_LINKS_SHOWN
  )
  if (rows.length === 0) {
    return null
  }
  const rest = rows.length - BOT_ITEM_WORK_LINKS_SHOWN
  return (
    <ul
      ref={viewportRef}
      aria-label={t('bots.items.view.links', 'Links')}
      className={cn('flex min-w-0 flex-wrap items-center gap-1', className)}
    >
      {rows.slice(0, BOT_ITEM_WORK_LINKS_SHOWN).map((row) => (
        <li key={row.key} className="flex min-w-0 max-w-full">
          <BotItemGitHubChip row={row} visible={visible} byRef onState={noteState} />
        </li>
      ))}
      {rest > 0 ? (
        // The item's header lists them all.
        <li
          aria-label={t('bots.items.view.moreLinks', '{{count}} more links', { count: rest })}
          className="text-2xs tabular-nums text-muted-foreground"
        >
          +{rest}
        </li>
      ) : null}
    </ul>
  )
}
