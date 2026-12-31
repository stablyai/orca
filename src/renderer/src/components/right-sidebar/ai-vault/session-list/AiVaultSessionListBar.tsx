import type React from 'react'
import { ChevronDown, ListFilter } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import type {
  AiVaultSearchSort,
  AiVaultSort,
  AiVaultSessionKind,
  AiVaultSortDirection
} from '#shared/ai-vault/contracts/ai-vault-types'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  aiVaultBrowseSortDirectionOptions,
  aiVaultBrowseSortMenu,
  aiVaultSearchSortMenu,
  type AiVaultSortMenu,
  type AiVaultSortOption
} from '../scope/ai-vault-sort-options'

/** Left-hand label while searching: how many hits the list is showing. */
export function aiVaultResultCountLabel(count: number, t: Translate = translate): string {
  return t('sessionSearch.panel.resultCount', '{{count}} results', {
    count,
    defaultValue_one: '{{count}} result'
  })
}

/** Left-hand label while browsing: the count, and how much of the scan filters hid. */
export function aiVaultSessionCountLabel(
  shown: number,
  loaded: number,
  t: Translate = translate
): string {
  if (shown !== loaded) {
    return t('sessionSearch.panel.sessionsShownOfLoaded', '{{shown}} of {{count}} sessions', {
      shown,
      count: loaded,
      defaultValue_one: '{{shown}} of {{count}} session'
    })
  }
  return t('sessionSearch.panel.sessionCount', '{{count}} sessions', {
    count: shown,
    defaultValue_one: '{{count}} session'
  })
}

type AiVaultSortDirectionChoice = {
  value: AiVaultSortDirection
  options: readonly AiVaultSortOption<AiVaultSortDirection>[]
  onChange: (value: AiVaultSortDirection) => void
}

type SessionKindProps = {
  sessionKind: AiVaultSessionKind
  onSessionKindChange: (kind: AiVaultSessionKind) => void
}

export function EmptySessionKind({
  sessionKind,
  onSessionKindChange
}: SessionKindProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
      <ListFilter className="size-5" aria-hidden="true" />
      <p role="status">
        {sessionKind === 'main'
          ? t('aiVault.noMainSessions', 'No main sessions in this list')
          : t('aiVault.noSubagents', 'No sub-agents in this list')}
      </p>
      <Button variant="outline" size="xs" onClick={() => onSessionKindChange('all')}>
        {t('aiVault.showAllSessions', 'Show all sessions')}
      </Button>
    </div>
  )
}

export function AiVaultSessionListBar<Value extends string>({
  counts,
  loaded,
  sessionKind,
  onSessionKindChange,
  value,
  menu,
  onChange,
  direction
}: SessionKindProps & {
  counts: Record<AiVaultSessionKind, number>
  loaded?: number
  value: Value
  menu: AiVaultSortMenu<Value>
  onChange: (value: Value) => void
  direction?: AiVaultSortDirectionChoice
}): React.JSX.Element {
  const t = useTranslate()
  const selected = menu.options.find((option) => option.value === value)
  const selectedDirection = direction?.options.find((option) => option.value === direction.value)
  const labels = {
    all: t('aiVault.allSessions', 'All sessions'),
    main: t('aiVault.mainSessions', 'Main sessions'),
    subagents: t('aiVault.subagentSessions', 'Sub-agents')
  }
  const shown = counts[sessionKind]
  const total = loaded ?? counts.all
  const countLabel =
    loaded === undefined
      ? aiVaultResultCountLabel(shown, t)
      : aiVaultSessionCountLabel(shown, loaded, t)
  return (
    <div className="flex h-8 shrink-0 items-center justify-between gap-1 border-b border-sidebar-border px-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="min-w-0 shrink"
            aria-label={`${labels[sessionKind]}, ${countLabel}`}
          >
            <span className="truncate">{labels[sessionKind]}</span>
            <span className="ml-1 shrink-0 text-2xs font-normal tabular-nums text-muted-foreground @max-[300px]/ai-vault:ml-0.5">
              {shown}
              {total !== shown ? (
                <span className={total > 99 ? '@max-[310px]/ai-vault:hidden' : undefined}>
                  /{total}
                </span>
              ) : null}
            </span>
            <ChevronDown className="size-3 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48">
          <DropdownMenuLabel>{t('aiVault.sessionType', 'Session type')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={sessionKind}
            onValueChange={(next) => {
              if (next === 'all' || next === 'main' || next === 'subagents') {
                onSessionKindChange(next)
              }
            }}
          >
            {(['all', 'main', 'subagents'] as const).map((kind) => (
              <DropdownMenuRadioItem value={kind} key={kind}>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-baseline justify-between gap-3">
                    {labels[kind]}
                    <span className="text-2xs tabular-nums text-muted-foreground">
                      {counts[kind]}
                    </span>
                  </span>
                  {kind === 'subagents' ? (
                    <span className="pr-6 text-2xs text-muted-foreground">
                      {t('aiVault.includesOrcaWorkers', 'Includes Orca workers')}
                    </span>
                  ) : null}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost-muted"
            size="xs"
            className="min-w-0 max-w-[46%] shrink"
            aria-label={menu.ariaLabel(selected?.label ?? '', selectedDirection?.label)}
          >
            <span className="truncate">{selected?.label}</span>
            <ChevronDown className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-0">
          <SortRadioGroup value={value} options={menu.options} onChange={onChange} />
          {direction ? (
            <>
              <DropdownMenuSeparator />
              <SortRadioGroup
                value={direction.value}
                options={direction.options}
                onChange={direction.onChange}
              />
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function SortRadioGroup<Value extends string>({
  value,
  options,
  onChange
}: {
  value: Value
  options: readonly AiVaultSortOption<Value>[]
  onChange: (value: Value) => void
}): React.JSX.Element {
  return (
    <DropdownMenuRadioGroup
      value={value}
      // Radix hands back a bare string; the option list is what narrows it.
      onValueChange={(next) => {
        const picked = options.find((option) => option.value === next)
        if (picked) {
          onChange(picked.value)
        }
      }}
    >
      {options.map((option) => (
        <DropdownMenuRadioItem key={option.value} value={option.value}>
          {option.label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}

export function AiVaultPanelSortBar({
  searching,
  counts,
  loaded,
  sessionKind,
  onSessionKindChange,
  sort,
  sortDirection,
  onSortDirectionChange,
  searchSort,
  onSortChange,
  onSearchSortChange
}: {
  searching: boolean
  counts: Parameters<typeof AiVaultSessionListBar>[0]['counts']
  loaded: number
  sessionKind: Parameters<typeof AiVaultSessionListBar>[0]['sessionKind']
  onSessionKindChange: Parameters<typeof AiVaultSessionListBar>[0]['onSessionKindChange']
  sort: AiVaultSort
  sortDirection: AiVaultSortDirection
  onSortDirectionChange: (value: AiVaultSortDirection) => void
  searchSort: AiVaultSearchSort
  onSortChange: (value: AiVaultSort) => void
  onSearchSortChange: (value: AiVaultSearchSort) => void
}): React.JSX.Element {
  const t = useTranslate()
  return searching ? (
    <AiVaultSessionListBar
      counts={counts}
      sessionKind={sessionKind}
      onSessionKindChange={onSessionKindChange}
      value={searchSort}
      menu={aiVaultSearchSortMenu(t)}
      onChange={onSearchSortChange}
    />
  ) : (
    <AiVaultSessionListBar
      counts={counts}
      loaded={loaded}
      sessionKind={sessionKind}
      onSessionKindChange={onSessionKindChange}
      value={sort}
      menu={aiVaultBrowseSortMenu(t)}
      onChange={onSortChange}
      direction={{
        value: sortDirection,
        options: aiVaultBrowseSortDirectionOptions(sort, t),
        onChange: onSortDirectionChange
      }}
    />
  )
}
