import type React from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import type { useAiVaultBulkDelete } from './use-ai-vault-bulk-delete'
import { ChevronDown, ListChecks, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AiVaultSortMenu } from '../scope/ai-vault-sort-options'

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

/** Report the visible count and current sort together, with one sort control. */
export function AiVaultSessionListBar<Value extends string>({
  bulk,
  label,
  value,
  menu,
  onChange
}: {
  bulk?: ReturnType<typeof useAiVaultBulkDelete>
  label: string
  value: Value
  menu: AiVaultSortMenu<Value>
  onChange: (value: Value) => void
}): React.JSX.Element {
  const t = useTranslate()
  const selection = bulk?.selection
  if (selection) {
    const { selected, candidates, busy } = selection
    return (
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-sidebar-border bg-sidebar-accent/60 pl-3 pr-1.5">
        <Checkbox
          aria-label={t('aiVault.bulk.all', 'Select all deletable sessions in the current list')}
          checked={
            selected.size === 0 ? false : selected.size === candidates.size ? true : 'indeterminate'
          }
          disabled={busy || candidates.size === 0}
          onCheckedChange={(checked) => selection.selectAll(checked === true)}
        />
        <span
          className="min-w-0 flex-1 truncate pl-1 text-xs font-semibold tabular-nums"
          aria-live="polite"
        >
          {t('aiVault.bulk.selected', '{{count}} selected', { count: selected.size })}
        </span>
        <Button variant="ghost" size="xs" disabled={busy} onClick={selection.cancel}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button
          variant="destructive"
          size="xs"
          disabled={busy || selected.size === 0}
          onClick={() => void selection.remove()}
        >
          <Trash2 />
          {t('common.delete', 'Delete')}
        </Button>
      </div>
    )
  }
  const selected = menu.options.find((option) => option.value === value)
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
            aria-label={menu.ariaLabel(selected?.label ?? '')}
          >
            {selected?.label}
            <ChevronDown className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-0">
          <DropdownMenuRadioGroup
            value={value}
            // Radix hands back a bare string; the option list is what narrows it.
            onValueChange={(next) => {
              const picked = menu.options.find((option) => option.value === next)
              if (picked) {
                onChange(picked.value)
              }
            }}
          >
            {menu.options.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {bulk && (
        <Button variant="ghost" size="xs" onClick={bulk.start}>
          <ListChecks />
          {t('aiVault.bulk.select', 'Select')}
        </Button>
      )}
    </div>
  )
}
