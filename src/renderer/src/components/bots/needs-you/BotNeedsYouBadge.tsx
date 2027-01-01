import {
  SidebarNotificationSymbol,
  useSidebarNotificationSymbols
} from '@/components/sidebar/SidebarNotificationSymbol'
import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { needsYouLabel } from './needs-you-label'

/** How many wait on the owner, in the time's place of a Bots sidebar row. A number alone, so it fits
 *  every width and language; a bot's hover card and a folder's tooltip say what it counts. */
export function BotNeedsYouBadge({ count }: { count: number }): React.JSX.Element {
  const symbols = useSidebarNotificationSymbols()
  const t = useTranslate()
  return (
    // Past the text's edge, so the filled badge sits as near its side as the picture does. Its tint
    // deepens inside a folder's button.
    <span className="-mr-1 flex h-4 min-w-5 shrink-0 items-center justify-center rounded-[5px] bg-agent-question/15 px-1.5 text-3xs leading-none font-semibold text-agent-question-text tabular-nums group-hover/needs-you:bg-agent-question/25">
      {symbols ? (
        <SidebarNotificationSymbol kind="needs" decorative className="mr-1 size-3" />
      ) : null}
      <span aria-hidden>{count > 999 ? '999+' : count}</span>
      <span className="sr-only">{needsYouLabel(t, count)}</span>
    </span>
  )
}
