import { Check, ChevronRight } from 'lucide-react'
import { FilePathCursorTooltip } from '@/components/file-actions/file-path-cursor-tooltip'
import { COMBOBOX_MENU_ROW } from '@/components/new-workspace/type-ahead/type-ahead-combobox-styles'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Repo } from '../../../../../shared/repository/repo-types'

type AutomationProjectHostMenuProps = {
  sources: readonly Repo[]
  selectedSourceId: string
  open: boolean
  otherMenuOpen: boolean
  onOpenChange: (open: boolean) => void
  onHoverChange: (hovered: boolean) => void
  hostLabelOf: (source: Repo) => string
  onSelect: (repoId: string) => void
}

/** The hosts one project is on, for a project open on several. */
export function AutomationProjectHostMenu({
  sources,
  selectedSourceId,
  open,
  otherMenuOpen,
  onOpenChange,
  onHoverChange,
  hostLabelOf,
  onSelect
}: AutomationProjectHostMenuProps): React.JSX.Element {
  const t = useTranslate()
  const labelCounts = new Map<string, number>()
  for (const source of sources) {
    const label = hostLabelOf(source)
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={t(
            'auto.components.automations.AutomationProjectCombobox.chooseHost',
            'Choose automation host'
          )}
          onClick={(event) => {
            // Pointing opens the menu, so a click must not close it. Keys may toggle it.
            if (event.detail !== 0) {
              event.preventDefault()
            }
            event.stopPropagation()
          }}
          onMouseDown={(event) => event.preventDefault()}
          className="flex w-7 shrink-0 items-center justify-center text-muted-foreground"
        >
          <ChevronRight className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={6}
        className="w-[min(260px,calc(100vw-1rem))] p-1"
        onMouseEnter={() => onHoverChange(true)}
        onMouseLeave={() => onHoverChange(false)}
        onCloseAutoFocus={(event) => {
          // Taking focus back would close the menu that just opened.
          if (otherMenuOpen) {
            event.preventDefault()
          }
        }}
      >
        <div>
          {sources.map((source) => {
            const label = hostLabelOf(source)
            const showDetail = Boolean(source.path) && (labelCounts.get(label) ?? 0) > 1
            const rowButton = (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(source.id)}
                className={cn(
                  COMBOBOX_MENU_ROW,
                  'w-full text-left transition-colors hover:bg-accent hover:text-accent-foreground',
                  showDetail && 'items-start'
                )}
              >
                <Check
                  className={cn(
                    'size-3.5 shrink-0 text-muted-foreground',
                    showDetail && 'mt-0.5',
                    source.id === selectedSourceId ? 'opacity-70' : 'opacity-0'
                  )}
                />
                {showDetail ? (
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{label}</div>
                    <p className="truncate text-[11px] leading-[15px] text-muted-foreground">
                      {source.path}
                    </p>
                  </div>
                ) : (
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                )}
              </button>
            )
            return source.path ? (
              <FilePathCursorTooltip key={source.id} path={source.path}>
                {rowButton}
              </FilePathCursorTooltip>
            ) : (
              <div key={source.id}>{rowButton}</div>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
