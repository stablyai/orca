import { useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { RailPageFilterPill } from '@/components/rail-page/RailPageFilterPill'
import { RailPageSearch } from '@/components/rail-page/RailPageSearch'
import { RailPageFilterButton, RailPageToolbar } from '@/components/rail-page/RailPageToolbar'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { Bot } from '#shared/bot-types'
import { BotAvatar } from '../avatars/BotAvatar'

export function BotBoardToolbar({
  bots,
  openCounts,
  botIds,
  onBotIds,
  query,
  onQuery
}: {
  bots: readonly Bot[]
  openCounts: ReadonlyMap<string, number>
  /** The bots shown; null for all. */
  botIds: readonly string[] | null
  onBotIds: (botIds: readonly string[]) => void
  query: string
  onQuery: (query: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const picked = botIds ?? []
  const shown = bots.filter((bot) => picked.includes(bot.id))
  // Picked bots lead, in the order they had as the menu opened, so rows don't jump under the pointer.
  const [lead, setLead] = useState<readonly string[]>([])
  const ordered = bots.toSorted((a, b) => Number(lead.includes(b.id)) - Number(lead.includes(a.id)))
  const botLabel = t('bots.groups.items.filterBot', 'Bot')
  const searchLabel = t('bots.items.search.label', 'Search items')
  return (
    <RailPageToolbar
      start={
        shown.length > 0 ? (
          <div className="flex items-center gap-1.5">
            {shown.map((bot) => (
              <RailPageFilterPill
                key={botRefKey(bot)}
                label={botLabel}
                value={bot.name}
                removeLabel={t('bots.items.filter.remove', 'Remove filter {{name}}', {
                  name: bot.name
                })}
                onClear={() => onBotIds(picked.filter((id) => id !== bot.id))}
              />
            ))}
          </div>
        ) : null
      }
      end={
        <>
          {bots.length > 0 ? (
            <DropdownMenu onOpenChange={(open) => open && setLead(picked)}>
              <DropdownMenuTrigger asChild>
                <RailPageFilterButton activeCount={shown.length} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-52">
                <DropdownMenuLabel>{botLabel}</DropdownMenuLabel>
                <div className="scrollbar-sleek max-h-80 overflow-y-auto">
                  {ordered.map((bot) => {
                    const count = openCounts.get(botRefKey(bot)) ?? 0
                    return (
                      <DropdownMenuCheckboxItem
                        key={botRefKey(bot)}
                        checked={picked.includes(bot.id)}
                        onSelect={(event) => event.preventDefault()}
                        onCheckedChange={(checked) =>
                          onBotIds(
                            checked === true
                              ? [...picked, bot.id]
                              : picked.filter((id) => id !== bot.id)
                          )
                        }
                      >
                        <BotAvatar bot={bot} className="size-4 shrink-0 rounded-full text-[9px]" />
                        <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                        {count > 0 ? (
                          <span className="text-2xs tabular-nums text-muted-foreground">
                            {count}
                          </span>
                        ) : null}
                      </DropdownMenuCheckboxItem>
                    )
                  })}
                </div>
                {shown.length > 0 ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => onBotIds([])}>
                      <X />
                      {t('bots.items.filter.clearAll', 'Clear filters')}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <RailPageSearch inputRef={inputRef} hasValue={query !== ''}>
            <div className="relative w-full">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={inputRef}
                value={query}
                onChange={(event) => onQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || isImeOwnedKeyboardEvent(event)) {
                    return
                  }
                  event.preventDefault()
                  if (query === '') {
                    inputRef.current?.blur()
                  } else {
                    onQuery('')
                  }
                }}
                placeholder={t('bots.items.search.placeholder', 'Search items…')}
                aria-label={searchLabel}
                density="compact"
                surface="background"
                inset="leadingIcon"
                adornment={query === '' ? 'shortcut' : 'none'}
              />
            </div>
          </RailPageSearch>
        </>
      }
    />
  )
}
