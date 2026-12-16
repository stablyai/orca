import type React from 'react'
import type { HostedEntry } from '../../../../shared/bots/bot-sidebar-host-filter'
import type { BotCollapseAll } from './use-bot-collapse-all'
import { BotSidebarOptionsMenu } from './BotSidebarOptionsMenu'
import { BotSidebarSearchButton } from './BotSidebarSearch'

/** The Bots header's options and search, beside New. */
export function BotSidebarHeaderTools({
  entries,
  collapseAll,
  searchOpen,
  searchButtonRef,
  onToggleSearch,
  showSearch = true
}: {
  entries: readonly HostedEntry[]
  collapseAll: BotCollapseAll | null
  searchOpen: boolean
  searchButtonRef: React.Ref<HTMLButtonElement>
  onToggleSearch: () => void
  showSearch?: boolean
}): React.JSX.Element {
  return (
    <div className="flex shrink-0 items-center gap-1 @max-[11rem]/bots-sidebar:-mx-1 @max-[11rem]/bots-sidebar:gap-0">
      <BotSidebarOptionsMenu entries={entries} collapseAll={collapseAll} />
      {showSearch ? (
        <BotSidebarSearchButton
          open={searchOpen}
          buttonRef={searchButtonRef}
          onToggle={onToggleSearch}
        />
      ) : null}
    </div>
  )
}
