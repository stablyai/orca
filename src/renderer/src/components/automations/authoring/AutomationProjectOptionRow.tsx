import { useRef } from 'react'
import { Check } from 'lucide-react'
import { FilePathCursorTooltip } from '@/components/file-actions/file-path-cursor-tooltip'
import { COMBOBOX_MENU_ROW } from '@/components/new-workspace/type-ahead/type-ahead-combobox-styles'
import { CommandItem } from '@/components/ui/command'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { cn } from '@/lib/class-names'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { AutomationProjectHostMenu } from './AutomationProjectHostMenu'

export function AutomationProjectOptionRow({
  repo,
  sources,
  selectedSource,
  selectedProject,
  highlighted,
  hasHostMenu,
  hostMenuOpen,
  otherHostMenuOpen,
  detail,
  showDetail,
  showHostLabels,
  getRepoHostLabel,
  onHighlight,
  onHostMenuHover,
  onHostMenuOpenChange,
  onSelect
}: {
  repo: Repo
  sources: readonly Repo[]
  selectedSource: Repo
  selectedProject: boolean
  highlighted: boolean
  hasHostMenu: boolean
  hostMenuOpen: boolean
  otherHostMenuOpen: boolean
  detail: string
  showDetail: boolean
  showHostLabels: boolean
  getRepoHostLabel?: (repo: Repo) => string | null | undefined
  onHighlight: () => void
  onHostMenuHover: (region: 'row' | 'content', hovered: boolean) => void
  onHostMenuOpenChange: (open: boolean) => void
  onSelect: (repoId: string) => void
}): React.JSX.Element {
  const enteredRef = useRef(false)
  const rowContent = (
    <div className={cn(COMBOBOX_MENU_ROW, 'min-w-0 flex-1', showDetail && 'items-start')}>
      <Check
        className={cn(
          'size-3.5 shrink-0 text-foreground',
          showDetail && 'mt-0.5',
          selectedProject ? 'opacity-100' : 'opacity-0'
        )}
      />
      {showDetail ? (
        <div className="min-w-0 flex-1">
          <RepoBadgeLabel
            name={repo.displayName}
            color={repo.badgeColor}
            repo={repo}
            className="max-w-full"
          />
          <p className="truncate text-xs leading-4 text-muted-foreground">{detail}</p>
        </div>
      ) : (
        <RepoBadgeLabel
          name={repo.displayName}
          color={repo.badgeColor}
          repo={repo}
          className="min-w-0 flex-1"
        />
      )}
    </div>
  )

  return (
    <div
      // Arrow-key scrolling under a resting pointer fires mouseenter, so wait for a move.
      onMouseEnter={() => {
        enteredRef.current = true
      }}
      onMouseMove={() => {
        onHighlight()
        if (hasHostMenu && enteredRef.current) {
          onHostMenuHover('row', true)
        }
        enteredRef.current = false
      }}
      onMouseLeave={() => {
        // Without a move this row never took over, so another row's close timer must keep running.
        if (hasHostMenu && !enteredRef.current) {
          onHostMenuHover('row', false)
        }
      }}
      className={cn(
        'group/automation-project-row flex items-stretch rounded-md transition-colors',
        highlighted && 'bg-accent text-accent-foreground'
      )}
    >
      <CommandItem
        value={repo.id}
        density="flush"
        className="min-w-0 flex-1"
        onSelect={() => onSelect(selectedSource.id)}
      >
        {/* Inside the item: cmdk drops the pointer handler that the tooltip needs. */}
        {detail ? (
          <FilePathCursorTooltip path={detail}>{rowContent}</FilePathCursorTooltip>
        ) : (
          rowContent
        )}
      </CommandItem>
      {hasHostMenu ? (
        <div
          className="flex shrink-0"
          onKeyDown={(event) => {
            // cmdk's root turns Enter into a select of the highlighted row.
            if (event.key === 'Enter') {
              event.stopPropagation()
              // Holding Enter must not also pick the host that gets focus.
              if (event.repeat) {
                event.preventDefault()
              }
            }
          }}
        >
          <AutomationProjectHostMenu
            sources={sources}
            selectedSourceId={selectedSource.id}
            open={hostMenuOpen}
            otherMenuOpen={otherHostMenuOpen}
            onOpenChange={onHostMenuOpenChange}
            onHoverChange={(hovered) => onHostMenuHover('content', hovered)}
            hostLabelOf={(source) =>
              (showHostLabels ? getRepoHostLabel?.(source) : null) ?? getRepoExecutionHostId(source)
            }
            onSelect={onSelect}
          />
        </div>
      ) : null}
    </div>
  )
}
