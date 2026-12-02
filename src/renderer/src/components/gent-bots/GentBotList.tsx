import { useState } from 'react'
import { Plus, Search } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { LazyNewBotDialog } from '@/components/bots/lazy-bot-dialogs'
import { botSidebarEntryKey } from '@/components/bots/bot-sidebar-entry-keys'
import { useBotPurposes } from '@/components/bots/use-bot-purposes'
import { botRefKey } from '@/lib/bot-hosts'
import { GentBotRow } from './GentBotRow'
import { selectGentBot } from './gent-bots-state'
import { openGentBotsScreen } from './gent-bots-view'
import type { GentBotEntry } from './use-gent-bot-entries'

type GentBotTab = 'all' | 'unread'

/** The All / Unread tabs with round search and new-bot buttons, the lead bot's face, then one flat
 *  row per bot; no nested chats. Search opens in place of the tabs. */
export function GentBotList({
  entries,
  selectedKey,
  lead
}: {
  entries: readonly GentBotEntry[]
  selectedKey: string | null
  lead: GentBotEntry | null
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [tab, setTab] = useState<GentBotTab>('all')
  const [newBotOpen, setNewBotOpen] = useState(false)
  const purposes = useBotPurposes()
  const needle = query.trim().toLocaleLowerCase()
  const unreadCount = entries.filter((entry) => entry.home.isUnread).length
  const shown = entries.filter(
    (entry) =>
      (tab === 'all' || entry.home.isUnread) &&
      (!needle ||
        entry.bot.name.toLocaleLowerCase().includes(needle) ||
        (purposes.get(botRefKey(entry.bot)) ?? '').toLocaleLowerCase().includes(needle))
  )
  // The lead is pinned only on the plain list; a search or the Unread tab lists it as a row.
  const pinned = tab === 'all' && !needle ? lead : null
  const rows = pinned ? shown.filter((entry) => entry.key !== pinned.key) : shown
  return (
    <nav className="gent-bots-list" aria-label="Bots">
      <div className="gent-bots-list-top">
        {searching ? (
          <label className="gent-bots-search">
            <Search className="size-4 shrink-0" aria-hidden />
            <input
              type="search"
              value={query}
              placeholder="Search"
              aria-label="Search bots"
              autoFocus
              onChange={(event) => setQuery(event.target.value)}
              onBlur={() => {
                if (!query.trim()) {
                  setSearching(false)
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setQuery('')
                  setSearching(false)
                }
              }}
            />
          </label>
        ) : (
          <div className="gent-bots-tabs" role="tablist" aria-label="Show">
            <GentBotTabButton tab="all" current={tab} onSelect={setTab}>
              All
            </GentBotTabButton>
            <GentBotTabButton tab="unread" current={tab} onSelect={setTab}>
              Unread
              {unreadCount > 0 ? <span className="gent-bots-tab-count">{unreadCount}</span> : null}
            </GentBotTabButton>
          </div>
        )}
        {searching ? null : (
          <GentRoundButton label="Search bots" onClick={() => setSearching(true)}>
            <Search className="size-4" />
          </GentRoundButton>
        )}
        <GentRoundButton label="New bot" onClick={() => setNewBotOpen(true)}>
          <Plus className="size-4" />
        </GentRoundButton>
      </div>
      <div className="gent-bots-list-scroll">
        {pinned ? <GentBotRow entry={pinned} selected={pinned.key === selectedKey} lead /> : null}
        {rows.map((entry) => (
          <GentBotRow key={entry.key} entry={entry} selected={entry.key === selectedKey} />
        ))}
        {shown.length === 0 ? (
          <GentBotListEmpty
            reason={entries.length === 0 ? 'none' : needle ? 'search' : 'unread'}
            query={query.trim()}
            onNewBot={() => setNewBotOpen(true)}
          />
        ) : null}
      </div>
      {newBotOpen ? (
        <LazyNewBotDialog
          open={newBotOpen}
          onOpenChange={(open, made) => {
            setNewBotOpen(open)
            if (made) {
              selectGentBot(botSidebarEntryKey(made))
            }
          }}
          // The dialog opens a new bot's workspace page; its chat belongs on this screen.
          onCreated={openGentBotsScreen}
        />
      ) : null}
    </nav>
  )
}

function GentRoundButton({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="gent-bots-round-button"
          aria-label={label}
          onClick={onClick}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function GentBotTabButton({
  tab,
  current,
  onSelect,
  children
}: {
  tab: GentBotTab
  current: GentBotTab
  onSelect: (tab: GentBotTab) => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={tab === current}
      className="gent-bots-tab"
      onClick={() => onSelect(tab)}
    >
      {children}
    </button>
  )
}

function GentBotListEmpty({
  reason,
  query,
  onNewBot
}: {
  reason: 'none' | 'search' | 'unread'
  query: string
  onNewBot: () => void
}): React.JSX.Element {
  if (reason === 'none') {
    return (
      <div className="gent-bots-empty">
        <p>No bots yet. A bot keeps its own chat, memory and routines.</p>
        <button type="button" className="gent-bots-pill-button" onClick={onNewBot}>
          <Plus className="size-4" />
          New bot
        </button>
      </div>
    )
  }
  return (
    <div className="gent-bots-empty">
      <p>{reason === 'search' ? `No bots match “${query}”.` : 'No unread chats.'}</p>
    </div>
  )
}
