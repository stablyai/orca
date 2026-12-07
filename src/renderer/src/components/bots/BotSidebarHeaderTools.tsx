import React, { useState } from 'react'
import { cn } from '@/lib/class-names'
import { SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS } from '@/components/sidebar/sidebar-header-reveal'
import type { HostedEntry } from '../../../../shared/bots/bot-sidebar-host-filter'
import { BotSidebarOptionsMenu } from './BotSidebarOptionsMenu'
import { BotSidebarSearchButton } from './BotSidebarSearch'

/** The Bots header's search and options; they show on header hover, as in Projects, while New stays put. */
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
    <div
      className={cn(
        'flex shrink-0 items-center gap-1',
        SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS,
        (searchOpen || optionsMenuOpen) && 'can-hover:opacity-100'
      )}
    >
      <BotSidebarSearchButton
        open={searchOpen}
        buttonRef={searchButtonRef}
        onToggle={onToggleSearch}
      />
      <BotSidebarOptionsMenu entries={entries} onMenuOpenChange={setOptionsMenuOpen} />
    </div>
  )
}
