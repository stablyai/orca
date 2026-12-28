import { useMemo } from 'react'
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { noHostsMatchLabel } from '@/components/host-picker/host-picker-copy'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { useTranslate } from '@/i18n/use-translate'
import {
  normalizeExecutionHostScope,
  type ExecutionHostScope
} from '#shared/execution-host/execution-host'
import {
  aiVaultHostScopeLabel,
  aiVaultHostScopeSearchText,
  type AiVaultHostScopeOption
} from '../scope/ai-vault-host-scope'

function AiVaultOtherHostsSubmenuContent({
  executionHostScope,
  options,
  onExecutionHostScopeChange
}: {
  executionHostScope: ExecutionHostScope
  options: readonly AiVaultHostScopeOption[]
  onExecutionHostScopeChange: (scope: ExecutionHostScope) => void
}): React.JSX.Element {
  const t = useTranslate()
  const searchableOptions = useMemo(
    () =>
      options.map((option) => {
        const displayLabel = aiVaultHostScopeLabel(option, t)
        return {
          ...option,
          displayLabel,
          searchText: aiVaultHostScopeSearchText(option, displayLabel)
        }
      }),
    [options, t]
  )
  const rows = useBoundedHostRows(searchableOptions)

  return (
    <>
      {rows.searchable ? (
        <HostListSearchField value={rows.query} onChange={rows.setQuery} inMenu />
      ) : null}
      <div className="max-h-80 overflow-y-auto scrollbar-sleek">
        {rows.searchable && rows.shown.length === 0 ? (
          <div className="px-2.5 py-2 text-xs text-muted-foreground">{noHostsMatchLabel(t)}</div>
        ) : (
          <DropdownMenuRadioGroup
            value={executionHostScope}
            onValueChange={(value) =>
              onExecutionHostScopeChange(normalizeExecutionHostScope(value))
            }
          >
            {rows.shown.map((option) => (
              <DropdownMenuRadioItem key={option.id} value={option.id}>
                <span className="min-w-0 truncate">{option.displayLabel}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        )}
      </div>
      <HostListOverflowNote hiddenCount={rows.hiddenCount} />
    </>
  )
}

export function AiVaultOtherHostsSubmenu({
  executionHostScope,
  options,
  onExecutionHostScopeChange
}: {
  executionHostScope: ExecutionHostScope
  options: readonly AiVaultHostScopeOption[]
  onExecutionHostScopeChange: (scope: ExecutionHostScope) => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          {t(
            'auto.components.right.sidebar.AiVaultPanelControls.otherConfiguredHosts',
            'Other configured hosts'
          )}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent scrollable className="min-w-44 max-w-64">
          <AiVaultOtherHostsSubmenuContent
            executionHostScope={executionHostScope}
            options={options}
            onExecutionHostScopeChange={onExecutionHostScopeChange}
          />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}
