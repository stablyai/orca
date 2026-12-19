import { useMemo, useState } from 'react'
import { Users } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { useTranslate } from '@/i18n/use-translate'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { useBotComputerLabel, useBotHostLabels } from './use-bot-host-label'
import { BotAvatar } from './BotAvatar'
import { folderNameKey } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

type Candidate = { entry: Entry; parent?: string }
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
  const [scroll, setScroll] = useState<HTMLDivElement | null>(null)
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
        const detail = [parent, labels.get(owner.hostId) ?? local].filter(Boolean).join(' · ')
        return { entry, detail, search: folderNameKey(`${owner.name} ${detail}`) }
      }),
    [eligible, labels, local]
  )
  const needle = folderNameKey(query)
  const matches = useMemo(
    () => (needle ? rows.filter((row) => row.search.includes(needle)) : rows),
    [rows, needle]
  )
  return (
    <>
      <Input
        autoFocus
        placeholder={t('bots.folders.find', 'Search bots and group chats')}
        aria-label={t('bots.folders.find', 'Search bots and group chats')}
        value={query}
        onChange={(e) => {
          if (scroll) {
            scroll.scrollTop = 0
          }
          setQuery(e.target.value)
        }}
      />
      <div ref={setScroll} className="scrollbar-sleek max-h-[40vh] overflow-y-auto">
        {matches.length ? (
          <VirtualizedList
            rows={matches}
            getRowKey={rowKey}
            scrollElement={scroll}
            estimateRowHeightPx={52}
            renderRow={({ entry, detail }) => (
              <label
                key={entry.id}
                className="flex cursor-pointer items-center gap-2 rounded-md p-2 hover:bg-accent"
              >
                <Checkbox
                  checked={selected.has(entry.id)}
                  onCheckedChange={() => toggle(entry.id)}
                />
                {entry.kind === 'bot' ? (
                  <BotAvatar bot={entry.bot} className="size-6" />
                ) : (
                  <Users className="size-6 text-muted-foreground" />
                )}
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm">{ownerOf(entry).name}</span>
                  <span className="truncate text-xs text-muted-foreground">{detail}</span>
                </span>
              </label>
            )}
          />
        ) : (
          <p className="p-2 text-sm text-muted-foreground">
            {eligible.length
              ? t('bots.folders.noMatches', 'No matches')
              : t('bots.folders.noMore', 'No other bots or group chats available.')}
          </p>
        )}
      </div>
    </>
  )
}
