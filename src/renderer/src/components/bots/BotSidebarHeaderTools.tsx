import React, { useState } from 'react'
import { cn } from '@/lib/class-names'
import { SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS } from '@/components/sidebar/sidebar-header-reveal'
import type { HostedEntry } from '../../../../shared/bots/bot-sidebar-host-filter'
import { BotSidebarOptionsMenu } from './BotSidebarOptionsMenu'
import { BotSidebarSearchButton } from './BotSidebarSearch'
import { BotFavoritesButton } from './BotSidebarFavorites'

/** The Bots header's options (shown on header hover, as in Projects) and search, which stays beside New. */
export function BotSidebarHeaderTools({
  entries,
  searchOpen,
  searchButtonRef,
  onToggleSearch
}: {
  entries: readonly HostedEntry[]
  searchOpen: boolean
  searchButtonRef: React.Ref<HTMLButtonElement>
  onToggleSearch: () => void
}): React.JSX.Element {
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false)
  return (
    <div className="flex shrink-0 items-center gap-1">
      <div
        className={cn(
          'flex shrink-0 items-center',
          SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS,
          optionsMenuOpen && 'can-hover:opacity-100'
        )}
      >
        <BotSidebarOptionsMenu entries={entries} onMenuOpenChange={setOptionsMenuOpen} />
      </div>
      {searchOpen ? null : <BotFavoritesButton />}
      <BotSidebarSearchButton
        open={searchOpen}
        buttonRef={searchButtonRef}
        onToggle={onToggleSearch}
      />
    </div>
  )
}
