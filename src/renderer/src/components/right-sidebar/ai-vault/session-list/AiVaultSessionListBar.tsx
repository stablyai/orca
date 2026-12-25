import type React from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AiVaultSortDirection } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSortMenu, AiVaultSortOption } from '../scope/ai-vault-sort-options'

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

/** Report the visible count and current sort together, with one sort control. `direction` adds
 *  its order choices below the sorts in the same menu. */
export function AiVaultSessionListBar<Value extends string>({
  label,
  value,
  menu,
  onChange,
  direction
}: {
  label: string
  value: Value
  menu: AiVaultSortMenu<Value>
  onChange: (value: Value) => void
  direction?: AiVaultSortDirectionChoice
}): React.JSX.Element {
  const selected = menu.options.find((option) => option.value === value)
  const selectedDirection = direction?.options.find((option) => option.value === direction.value)
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 border-b border-sidebar-border bg-sidebar-accent/60 pl-3 pr-1.5">
      <span className="min-w-0 flex-1 truncate text-xs font-semibold tabular-nums text-foreground">
        {label}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0"
            aria-label={menu.ariaLabel(selected?.label ?? '', selectedDirection?.label)}
          >
            {selected?.label}
            <ChevronDown className="text-muted-foreground" />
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
