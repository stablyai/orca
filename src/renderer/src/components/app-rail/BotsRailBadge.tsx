// The Bots rail button's count: how many bots wait on the owner, so it shows without opening the page.
// It reads the sidebar's own bot facts, which the renderer already holds; it fetches nothing.
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBotSidebarFacts } from '../bots/use-bot-sidebar-facts'

/** Past this the badge reads "9+", as small as the rail's icons. */
const MAX_SHOWN = 9

export function botsRailBadgeText(count: number): string {
  return count > MAX_SHOWN ? `${MAX_SHOWN}+` : String(count)
}

/** Its own leaf, so a bot's change re-renders only the badge and never the rail. */
export const BotsRailBadge = React.memo(function BotsRailBadge({
  id
}: {
  id: string
}): React.JSX.Element {
  const t = useTranslate()
  const { savedFacts } = useBotSidebarFacts()
  const count = savedFacts.filter((fact) => fact.sortSignal === 'attention').length
  return (
    <>
      {/* Always present, so the button's aria-describedby never names a missing element. */}
      {/* Polite, so a bot starting to wait is announced without interrupting. */}
      <span id={id} className="sr-only" role="status" aria-live="polite">
        {count > 0
          ? t('components.botView.railNeedsYou', '{{count}} bots need you', {
              count,
              defaultValue_one: '{{count}} bot needs you'
            })
          : ''}
      </span>
      {count > 0 ? (
        <span
          aria-hidden
          // Needs you's own amber, ringed in the rail's color so it reads as cut out of the icon.
          className="pointer-events-none absolute -top-[5px] -right-[6px] flex h-[13px] min-w-[13px] items-center justify-center rounded-full bg-status-warning-text px-[3px] text-[9px] leading-none font-semibold text-background tabular-nums ring-2 ring-worktree-sidebar"
        >
          {botsRailBadgeText(count)}
        </span>
      ) : null}
    </>
  )
})
