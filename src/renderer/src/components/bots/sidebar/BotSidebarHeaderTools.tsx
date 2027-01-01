import React, { useState } from 'react'
import { cn } from '@/lib/class-names'
import { SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS } from '@/components/sidebar/sidebar-header-reveal'
import type { HostedEntry } from '#shared/bots/sidebar/bot-sidebar-host-filter'
import { BotBoardButton } from '../board/BotBoardButton'
import { BotSidebarOptionsMenu } from './BotSidebarOptionsMenu'
import { BotSidebarSearchButton } from './BotSidebarSearch'

/** The Bots header's options (shown on header hover, as in Projects) and search, which stays beside New. */
export function BotSidebarHeaderTools({
  entries,
  searchOpen,
  searchButtonRef,
  onToggleSearch,
  showSearch = true
}: {
  entries: readonly HostedEntry[]
  searchOpen: boolean
  searchButtonRef: React.Ref<HTMLButtonElement>
  onToggleSearch: () => void
  showSearch?: boolean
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
      <BotBoardButton />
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
