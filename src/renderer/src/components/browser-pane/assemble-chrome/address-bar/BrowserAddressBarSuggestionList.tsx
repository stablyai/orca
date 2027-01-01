import { FileText, Search } from 'lucide-react'
import { BrowserFavicon } from '@/components/browser-pane/describe-page/browser-favicon'
import { Button } from '@/components/ui/button'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import {
  browserAddressBarSuggestionValue,
  type BrowserAddressBarSuggestion
} from './browser-address-bar-suggestions'
import BrowserHistoryRowRemoveButton from '../../history/BrowserHistoryRowRemoveButton'
import { isRemovableHistoryRow } from '../../history/browser-history-row-removal'

const NO_SELECTED_ROW = 'orca:no-selected-row'

type BrowserAddressBarSuggestionListProps = {
  suggestions: BrowserAddressBarSuggestion[]
  selectedValue: string
  onSelectedValueChange: (value: string) => void
  onSelect: (suggestion: BrowserAddressBarSuggestion) => void
  hasSwitchTarget: (suggestion: BrowserAddressBarSuggestion) => boolean
  /** The row whose button holds keyboard focus (focus itself stays in the input). */
  switchFocusedUrl: string | null
  onSwitchToTab: (url: string) => void
  onRemove: (suggestion: BrowserAddressBarSuggestion) => void
}

export default function BrowserAddressBarSuggestionList({
  suggestions,
  selectedValue,
  onSelectedValueChange,
  onSelect,
  hasSwitchTarget,
  switchFocusedUrl,
  onSwitchToTab,
  onRemove
}: BrowserAddressBarSuggestionListProps): React.ReactElement {
  const t = useTranslate()
  return (
    // cmdk auto-selects its first row for an empty value; use a sentinel when Enter has no target.
    <Command
      shouldFilter={false}
      value={selectedValue || NO_SELECTED_ROW}
      onValueChange={onSelectedValueChange}
    >
      <CommandList id="browser-history-listbox" role="listbox">
        <CommandGroup>
          {suggestions.map((entry) => (
            <CommandItem
              selection="menu"
              key={browserAddressBarSuggestionValue(entry)}
              value={browserAddressBarSuggestionValue(entry)}
              // Keep the address focused so blur cannot dismiss the row before click.
              onMouseDown={(event) => {
                if (event.button === 0) {
                  event.preventDefault()
                }
              }}
              onSelect={() => onSelect(entry)}
              className="flex items-center gap-2 px-3 py-2"
            >
              {entry.isSearch ? (
                <Search className="size-3.5 shrink-0 text-muted-foreground" />
              ) : entry.docLocation ? (
                <FileText className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <BrowserFavicon
                  faviconUrl={entry.faviconUrl}
                  className="size-3.5"
                  fallbackClassName="text-muted-foreground"
                />
              )}
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm">{entry.title}</span>
                {entry.subtitle ? (
                  <span className="truncate text-xs text-muted-foreground in-data-[selected=true]:text-popover-foreground/85">
                    {entry.subtitle}
                  </span>
                ) : null}
              </div>
              {hasSwitchTarget(entry) ? (
                <Button
                  // Focus stays in the input, so show virtual button focus without relying on :focus-visible.
                  variant={entry.url === switchFocusedUrl ? 'default' : 'outline'}
                  size="xs"
                  tabIndex={-1}
                  className="shrink-0"
                  // Why: keep focus in the address bar so the list stays open through the click.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation()
                    onSwitchToTab(entry.url)
                  }}
                >
                  {t('auto.components.tab.bar.TabBarCreateEntry.8f0a1c4d92', 'Switch to tab')}
                </Button>
              ) : null}
              {isRemovableHistoryRow(entry) ? (
                <BrowserHistoryRowRemoveButton onRemove={() => onRemove(entry)} />
              ) : null}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}
