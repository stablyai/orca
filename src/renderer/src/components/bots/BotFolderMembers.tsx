import { useMemo, useRef, useState } from 'react'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import { botGroupFaces } from '../../../../shared/bots/bot-group-face-layout'
import { botGroupMemberBots } from '../../../../shared/bots/bot-group-roster'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { useBotComputerLabel, useBotHostLabels } from './use-bot-host-label'
import { BotAvatar } from './BotAvatar'
import { BotGroupFaces } from './BotGroupFaces'
import { BotPickFilter, BotPickNoMatches, BotPickRow } from './BotPickList'
import { FolderGlyph } from './BotFolderMenu'
import { folderNameKey, type BotFolder } from './bot-sidebar-folders'
import { useBotPurposes } from './use-bot-purposes'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

type Candidate = { entry: Entry; parent?: BotFolder }
const ROW_HEIGHT_PX = 44
// The list's own padding and border.
const LIST_CHROME_PX = 10
// A capped list ends partway into a row, at any window height, so a cut-off name shows there is more.
const PEEK_PX = LIST_CHROME_PX / 2 + 28
const LIST_MAX_HEIGHT = `calc(round(down, min(20rem, 40vh) - ${PEEK_PX}px, ${ROW_HEIGHT_PX}px) + ${PEEK_PX}px)`
const rowKey = ({ entry }: Candidate) => entry.id
const ownerOf = (entry: Entry) => (entry.kind === 'bot' ? entry.bot : entry.group)

export function BotFolderMembers({
  eligible,
  selected,
  toggle
}: {
  eligible: readonly Candidate[]
  selected: ReadonlySet<string>
  toggle: (id: string) => void
}) {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [popped, setPopped] = useState<string | null>(null)
  const [scroll, setScroll] = useState<HTMLDivElement | null>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const bots = useBots()
  const purposes = useBotPurposes(eligible.some(({ entry }) => entry.kind === 'bot'))
  const local =
    useBotComputerLabel(LOCAL_EXECUTION_HOST_ID) ?? t('bots.folders.local', 'This computer')
  const hosts = useMemo(
    () => [...new Set(eligible.map(({ entry }) => ownerOf(entry).hostId))],
    [eligible]
  )
  const labels = useBotHostLabels(hosts)
  const rows = useMemo(
    () =>
      eligible.map(({ entry, parent }) => {
        const owner = ownerOf(entry)
        const host = labels.get(owner.hostId) ?? local
        const members = entry.kind === 'group' ? botGroupMemberBots(entry.group, bots) : []
        const about =
          entry.kind === 'bot'
            ? purposes.get(botRefKey(entry.bot))
            : members.map((bot) => bot.name).join(', ')
        // One computer for every row says nothing, so name it only when they differ.
        const detail = [hosts.length > 1 && host, about].filter(Boolean).join(' · ')
        return {
          entry,
          parent,
          members,
          detail,
          search: folderNameKey([owner.name, parent?.name, host, about].filter(Boolean).join(' '))
        }
      }),
    [eligible, labels, local, hosts.length, bots, purposes]
  )
  const needle = folderNameKey(query)
  const matches = useMemo(
    () => (needle ? rows.filter((row) => row.search.includes(needle)) : rows),
    [rows, needle]
  )
  const search = (value: string) => {
    scroll?.scrollTo({ top: 0 })
    setQuery(value)
  }
  if (!eligible.length) {
    return (
      <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
        {t('bots.folders.noMore', 'No other bots or group chats available.')}
      </p>
    )
  }
  return (
    <div className="grid min-w-0 gap-2">
      <BotPickFilter
        compact
        quiet
        autoFocus
        inputRef={filterRef}
        label={t('bots.folders.find', 'Search bots and group chats')}
        value={query}
        onChange={search}
      />
      {/* Sized by every row, so filtering never moves the search field or the footer. */}
      <div
        ref={setScroll}
        role="group"
        aria-label={t('bots.folders.add', 'Add bots or group chats')}
        className="scrollbar-sleek overflow-y-auto rounded-md border border-border p-1"
        style={{
          height: rows.length * ROW_HEIGHT_PX + LIST_CHROME_PX,
          maxHeight: LIST_MAX_HEIGHT
        }}
      >
        {matches.length ? (
          <VirtualizedList
            rows={matches}
            getRowKey={rowKey}
            scrollElement={scroll}
            estimateRowHeightPx={ROW_HEIGHT_PX}
            renderRow={({ entry, parent, members, detail }) => (
              <BotPickRow
                key={entry.id}
                role="checkbox"
                aria-checked={selected.has(entry.id)}
                indicator="checkbox"
                // A pointer pick leaves focus in the search field.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setPopped(selected.has(entry.id) ? null : entry.id)
                  toggle(entry.id)
                }}
                picture={
                  entry.kind === 'bot' ? (
                    <BotAvatar bot={entry.bot} className="size-7 rounded-md text-xs" />
                  ) : (
                    <BotGroupFaces
                      faces={botGroupFaces(members, botRefKey)}
                      className="size-7"
                      slot={28}
                    />
                  )
                }
                name={ownerOf(entry).name}
                detail={detail}
                on={selected.has(entry.id)}
                pop={popped === entry.id}
                trailing={
                  parent ? (
                    <span
                      className="mr-1 flex max-w-32 min-w-0 shrink-0 items-center gap-1 text-xs text-muted-foreground"
                      title={parent.name}
                    >
                      <FolderGlyph folder={parent} className="size-3.5 text-xs" />
                      <span className="truncate">{parent.name}</span>
                    </span>
                  ) : null
                }
              />
            )}
          />
        ) : (
          <BotPickNoMatches filterRef={filterRef} onChange={search} />
        )}
      </div>
    </div>
  )
}
