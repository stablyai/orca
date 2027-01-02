import { Users } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import { botGroupMemberBots } from '#shared/bots/groups/bot-group-roster'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { useBotComputerLabel, useBotHostLabels } from '../hosts/use-bot-host-label'
import { BotAvatar } from '../avatars/BotAvatar'
import { BotPickFilter, BotPickNoMatches, BotPickRow } from '../groups/BotPickList'
import type { BotFolder } from './bot-sidebar-folders'
import { useKnownBotPurposes } from '../create/use-bot-purposes'
import type { BotSidebarSelectionEntry as Entry } from '../sidebar/ordering/use-bot-sidebar-selection'

type Candidate = { entry: Entry; parent?: BotFolder }
const ROW_HEIGHT_PX = 40
// A capped list ends partway into a row, at any window height, so a cut-off name shows there is more.
const PEEK_PX = 20
const LIST_MAX_HEIGHT = `calc(round(down, min(18rem, 40vh) - ${PEEK_PX}px, ${ROW_HEIGHT_PX}px) + ${PEEK_PX}px)`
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
  const purposes = useKnownBotPurposes()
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
        const hostLabel = hosts.length > 1 ? host : ''
        const detail = [parent?.name, hostLabel].filter(Boolean).join(' · ')
        const checkedDetail = [
          parent ? t('bots.folders.fromFolder', 'From {{name}}', { name: parent.name }) : '',
          hostLabel
        ]
          .filter(Boolean)
          .join(' · ')
        const title = [owner.name, hostLabel, parent?.name, about].filter(Boolean).join(' — ')
        return {
          entry,
          name: owner.name,
          detail,
          checkedDetail,
          title,
          search: foldSearchText(
            [owner.name, parent?.name, host, about].filter(Boolean).join('\n').normalize('NFKC')
          )
        }
      }),
    [eligible, labels, local, hosts.length, bots, purposes, t]
  )
  const searchWords = useMemo(() => toSearchWords(query.normalize('NFKC')), [query])
  const matches = useMemo(
    () =>
      rows.filter((row) =>
        searchWords.every((word) => includesComposedSearchText(row.search, word))
      ),
    [rows, searchWords]
  )
  const search = (value: string) => {
    scroll?.scrollTo({ top: 0 })
    setQuery(value)
  }
  if (!eligible.length) {
    return (
      <p className="rounded-md bg-foreground/[0.03] px-4 py-7 text-center text-sm text-muted-foreground">
        {t('bots.folders.noMore', 'No other bots or group chats available.')}
      </p>
    )
  }
  return (
    <div className="grid min-w-0 gap-2.5">
      <BotPickFilter
        compact
        quiet
        flush
        autoFocus
        inputRef={filterRef}
        label={t('common.search', 'Search')}
        value={query}
        onChange={search}
      />
      {/* Sized by every row, so filtering never moves the search field or the footer. */}
      <div
        ref={setScroll}
        role="group"
        aria-label={t('bots.folders.add', 'Add bots or group chats')}
        className="scrollbar-sleek -mx-[9px] overflow-y-auto"
        style={{
          height: rows.length * ROW_HEIGHT_PX,
          maxHeight: LIST_MAX_HEIGHT
        }}
      >
        {matches.length ? (
          <VirtualizedList
            rows={matches}
            getRowKey={rowKey}
            scrollElement={scroll}
            estimateRowHeightPx={ROW_HEIGHT_PX}
            renderRow={({ entry, name, detail, checkedDetail, title }) => {
              const checked = selected.has(entry.id)
              return (
                <BotPickRow
                  key={entry.id}
                  role="checkbox"
                  aria-checked={checked}
                  indicator="checkbox"
                  flush
                  title={title}
                  // A pointer pick leaves focus in the search field.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setPopped(checked ? null : entry.id)
                    toggle(entry.id)
                  }}
                  picture={
                    entry.kind === 'bot' ? (
                      <BotAvatar bot={entry.bot} className="size-7 rounded-md text-xs" />
                    ) : (
                      <span className="flex size-7 items-center justify-center rounded-md bg-foreground/[0.06] text-muted-foreground">
                        <Users className="size-4" />
                      </span>
                    )
                  }
                  name={name}
                  detail={checked ? checkedDetail : detail}
                  on={checked}
                  pop={popped === entry.id}
                />
              )
            }}
          />
        ) : (
          <BotPickNoMatches filterRef={filterRef} onChange={search} />
        )}
      </div>
    </div>
  )
}
