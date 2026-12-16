import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { NestedBotSidebarEntries } from '../../../../shared/bots/bot-sidebar-placement'
import { BotFoldChevron } from './BotFoldChevron'

/** A bot's row as the owner placed it: indented under its main bot, dimmed while hidden, and as a
 *  main bot followed by the toggle that folds its helpers. */
export function BotSidebarPlacedEntry({
  id,
  nesting,
  children
}: {
  id: string
  nesting: Pick<NestedBotSidebarEntries<unknown>, 'parentOf' | 'helpers'>
  children: React.ReactNode
}): React.JSX.Element {
  const nested = nesting.parentOf.has(id)
  const helpers = nesting.helpers.get(id)?.length ?? 0
  const t = useTranslate()
  const hidden = useAppStoreKey(
    'botSidebarPlacements',
    (placements) => placements[id]?.hidden === true
  )
  const helpersOpen = useAppStoreKey(
    'botSidebarPlacements',
    (placements) => placements[id]?.helpersOpen === true
  )
  const setPlacement = appStoreActions.setBotSidebarPlacement
  return (
    <div
      className={cn('flex flex-col', nested && 'ml-4', hidden && 'opacity-60')}
      data-bot-sidebar-hidden={hidden ? '' : undefined}
    >
      {children}
      {helpers > 0 ? (
        <div className="flex min-w-0 items-center pr-2 pl-7 text-2xs text-muted-foreground">
          <button
            type="button"
            aria-expanded={helpersOpen}
            className="flex cursor-pointer items-center gap-1 rounded-sm whitespace-nowrap outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={() => setPlacement(id, { helpersOpen: !helpersOpen })}
          >
            <BotFoldChevron open={helpersOpen} className="size-3" />
            {t('bots.helpers.count', '{{count}} helper bots', {
              count: helpers,
              defaultValue_one: '{{count}} helper bot'
            })}
          </button>
        </div>
      ) : null}
    </div>
  )
}
