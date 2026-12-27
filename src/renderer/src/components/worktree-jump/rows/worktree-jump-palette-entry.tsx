import { WorktreeJumpPaletteTaskRow } from '../tasks/worktree-jump-palette-task-row'
import { memo } from 'react'
import type React from 'react'
import { LayoutTemplate, Search } from 'lucide-react'
import { flushSync } from 'react-dom'
import { CommandItem, CommandList } from '@/components/ui/command'
import { cn } from '@/lib/class-names'
import { PaletteCreateWorktreeRow } from '@/components/cmd-j/PaletteCreateWorktreeRow'
import type { PaletteListEntry } from '../worktree-jump-palette-model'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'
import { WorktreeJumpPaletteWorktreeRow } from './worktree-jump-palette-worktree-row'
import {
  WorktreeJumpPaletteActionRow,
  WorktreeJumpPaletteProjectRow
} from './worktree-jump-palette-project-action-rows'
import { WorktreeJumpPaletteWorkspaceTabRow } from './worktree-jump-palette-workspace-tab-row'
import {
  WorktreeJumpPaletteBrowserRow,
  WorktreeJumpPaletteSimulatorRow
} from './worktree-jump-palette-browser-simulator-rows'
import { useTranslate } from '@/i18n/use-translate'
import { WorktreeJumpPaletteExtraRow } from './worktree-jump-palette-extra-row'

// Split-tab requests end on close. Keep the committed rows while the inert dialog fades.
export const PaletteList = memo(
  function PaletteList({
    visible: _visible,
    ...props
  }: React.ComponentProps<typeof CommandList> & { visible: boolean }) {
    return <CommandList variant="palette" animateHeight {...props} />
  },
  (_, next) => !next.visible
)

export function WorktreeJumpPaletteEntry({
  entry,
  renderKey,
  controller
}: {
  entry: PaletteListEntry
  renderKey: string
  controller: WorktreeJumpPaletteController
}): React.JSX.Element {
  const t = useTranslate()
  if (entry.type === 'section-header') {
    return (
      <div className="mx-0.5 mt-2.5 mb-1 h-4 truncate px-3 text-[11px] font-medium leading-4 uppercase tracking-wider text-muted-foreground/70 first:mt-0.5">
        {entry.label}
      </div>
    )
  }
  if (entry.type === 'bot-scope-action') {
    const Icon = entry.action === 'browse-templates' ? LayoutTemplate : Search
    return (
      <CommandItem
        value={renderKey}
        onSelect={() => controller.handleSelectItem(entry)}
        shape="palette-row"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="flex h-5 w-4 shrink-0 items-center justify-center">
            <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
          </div>
          <span className="min-w-0 truncate text-[13px] text-foreground">{entry.label}</span>
        </div>
      </CommandItem>
    )
  }
  if (entry.type === 'hint') {
    return (
      <CommandItem
        value={renderKey}
        onSelect={() => {
          // Disabled actions occupy a row even though keyboard selection skips them.
          const rows = () =>
            Array.from(
              controller.listRef.current?.querySelectorAll<HTMLElement>('[cmdk-item]') ?? []
            )
          const previousRows = rows()
          const hintIndex = previousRows.findIndex((row) => row.dataset.value === renderKey)
          if (hintIndex === -1) {
            return
          }
          const nextRowId = previousRows[hintIndex + 1]?.dataset.value
          flushSync(() => entry.onSeeMore?.())
          const expandedRows = rows()
          const nextIndex = expandedRows.findIndex((row) => row.dataset.value === nextRowId)
          const enabled = (row: HTMLElement) => row.ariaDisabled !== 'true'
          // Keep a remaining hint selectable. A final disabled-only page falls back one enabled row.
          const target =
            expandedRows.slice(hintIndex, nextIndex === -1 ? undefined : nextIndex).find(enabled) ??
            expandedRows.slice(0, hintIndex).findLast(enabled)
          if (target?.dataset.value) {
            controller.selectExplicitly(target.dataset.value)
            target.scrollIntoView({ block: 'nearest' })
          }
          controller.inputRef.current?.focus()
        }}
        className={cn(
          'group mx-0.5 mt-1 min-h-0 gap-2 py-1.5 text-[12px] text-muted-foreground',
          'data-[selected=true]:bg-accent/60'
        )}
      >
        <span className="truncate">{entry.label}</span>
        {entry.onSeeMore ? (
          <span className="h-6 shrink-0 rounded-md border border-input bg-background px-2 text-xs font-medium leading-6 text-foreground">
            {t('worktreeJumpPalette.seeMore', 'See more')}
          </span>
        ) : null}
      </CommandItem>
    )
  }
  if (entry.type === 'create-worktree') {
    const linearPreview = controller.currentLinearIssuePreview
    return (
      <PaletteCreateWorktreeRow
        className="group mx-0.5 mt-1 flex cursor-pointer items-center gap-3 rounded-lg border border-transparent px-3 py-1.5 text-left outline-none transition-[background-color,border-color,box-shadow] data-[selected=true]:border-border data-[selected=true]:bg-accent data-[selected=true]:text-foreground"
        createWorktreeName={controller.createWorktreeName}
        linearIdentifier={controller.linearIssueUrlIntent?.identifier ?? null}
        linearIssue={linearPreview?.issue ?? null}
        linearPending={controller.linearIssueUrlIntent !== null && linearPreview?.loading !== false}
        showLinearLoadingFeedback={controller.showLinearLoadingFeedback}
        taskUrlPreview={controller.taskUrlCreatePreview}
        onSelect={controller.handleCreateWorktree}
      />
    )
  }
  if (entry.type === 'worktree') {
    return (
      <WorktreeJumpPaletteWorktreeRow entry={entry} renderKey={renderKey} controller={controller} />
    )
  }
  if (entry.type === 'task') {
    return (
      <WorktreeJumpPaletteTaskRow entry={entry} renderKey={renderKey} controller={controller} />
    )
  }
  if (entry.type === 'project-target') {
    return (
      <WorktreeJumpPaletteProjectRow entry={entry} renderKey={renderKey} controller={controller} />
    )
  }
  if (entry.type === 'settings' || entry.type === 'quick-action') {
    return (
      <WorktreeJumpPaletteActionRow entry={entry} renderKey={renderKey} controller={controller} />
    )
  }
  if (entry.type === 'workspace-tab') {
    return (
      <WorktreeJumpPaletteWorkspaceTabRow
        entry={entry}
        renderKey={renderKey}
        controller={controller}
      />
    )
  }
  if (entry.type === 'extra') {
    return (
      <WorktreeJumpPaletteExtraRow entry={entry} renderKey={renderKey} controller={controller} />
    )
  }
  if (entry.type === 'simulator-tab') {
    return (
      <WorktreeJumpPaletteSimulatorRow
        entry={entry}
        renderKey={renderKey}
        controller={controller}
      />
    )
  }
  return (
    <WorktreeJumpPaletteBrowserRow entry={entry} renderKey={renderKey} controller={controller} />
  )
}
