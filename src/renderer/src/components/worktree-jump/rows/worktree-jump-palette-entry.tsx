import { WorktreeJumpPaletteTaskRow } from '../tasks/worktree-jump-palette-task-row'
import { memo } from 'react'
import type React from 'react'
import { LayoutTemplate, Search } from 'lucide-react'
import { flushSync } from 'react-dom'
import { CommandItem } from '@/components/ui/command'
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
          const previousIndex = controller.selectionItemIds.indexOf(renderKey)
          flushSync(() => entry.onSeeMore?.())
          const expandedItemId = Array.from(
            controller.listRef.current?.querySelectorAll<HTMLElement>('[cmdk-item]') ?? []
          )[previousIndex]?.getAttribute('data-value')
          if (expandedItemId) {
            controller.setSelectedItemId(expandedItemId)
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

function areEntryListPropsEqual(
  prev: { controller: WorktreeJumpPaletteController },
  next: { controller: WorktreeJumpPaletteController }
): boolean {
  const a = prev.controller
  const b = next.controller
  // Ignore urgent query / selectedItemId / commandSelectedItemId so arrow keys and urgent keystrokes skip row re-renders.
  return (
    a.listEntries === b.listEntries &&
    a.listEntryRenderKeys === b.listEntryRenderKeys &&
    a.selectionItemIds === b.selectionItemIds &&
    a.createWorktreeName === b.createWorktreeName &&
    a.currentLinearIssuePreview === b.currentLinearIssuePreview &&
    a.linearIssueUrlIntent === b.linearIssueUrlIntent &&
    a.showLinearLoadingFeedback === b.showLinearLoadingFeedback &&
    a.taskUrlCreatePreview === b.taskUrlCreatePreview &&
    a.paletteNowMs === b.paletteNowMs &&
    a.hasQuery === b.hasQuery &&
    a.hostFilterActive === b.hostFilterActive &&
    a.activeWorktreeId === b.activeWorktreeId &&
    a.activeWorkspaceExecutionHostId === b.activeWorkspaceExecutionHostId &&
    a.repoMap === b.repoMap &&
    a.repoByHostIdentity === b.repoByHostIdentity &&
    a.hostOptions === b.hostOptions &&
    a.sshConnectionStates === b.sshConnectionStates &&
    a.lastVisitedAtByWorktreeId === b.lastVisitedAtByWorktreeId &&
    a.recentTabRowByItem === b.recentTabRowByItem &&
    a.handleSelectItem === b.handleSelectItem
  )
}

export const WorktreeJumpPaletteEntryList = memo(function WorktreeJumpPaletteEntryList({
  controller
}: {
  controller: WorktreeJumpPaletteController
}): React.JSX.Element {
  return (
    <>
      {controller.listEntries.map((entry, index) => (
        <WorktreeJumpPaletteEntry
          key={controller.listEntryRenderKeys[index] ?? entry.id}
          entry={entry}
          renderKey={controller.listEntryRenderKeys[index] ?? entry.id}
          controller={controller}
        />
      ))}
    </>
  )
}, areEntryListPropsEqual)
