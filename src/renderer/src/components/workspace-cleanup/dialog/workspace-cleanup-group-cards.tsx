import React, { useRef } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  WORKSPACE_CLEANUP_GROUPS,
  type WorkspaceCleanupGroup
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-groups'

export const WORKSPACE_CLEANUP_GROUP_PANEL_ID = 'workspace-cleanup-group-panel'

export function getWorkspaceCleanupGroupTabId(group: WorkspaceCleanupGroup): string {
  return `workspace-cleanup-group-tab-${group}`
}

export type WorkspaceCleanupGroupSummary = {
  count: number
  /** Rows the user ticked in this group; shown only when above zero. */
  selectedCount: number
}

export function WorkspaceCleanupGroupCards({
  active,
  summaries,
  onChange
}: {
  active: WorkspaceCleanupGroup
  summaries: Readonly<Record<WorkspaceCleanupGroup, WorkspaceCleanupGroupSummary>>
  onChange: (group: WorkspaceCleanupGroup) => void
}): React.JSX.Element {
  const t = useTranslate()
  const tabRefs = useRef(new Map<WorkspaceCleanupGroup, HTMLButtonElement>())
  const names: Record<WorkspaceCleanupGroup, string> = {
    'nothing-local': t('components.workspace.cleanup.group.nothingLocal', 'Nothing local'),
    'local-files': t('components.workspace.cleanup.group.localFiles', 'Has local files'),
    'cannot-delete': t('components.workspace.cleanup.group.cannotDelete', "Can't delete")
  }

  const moveTo = (index: number): void => {
    const next = WORKSPACE_CLEANUP_GROUPS[(index + WORKSPACE_CLEANUP_GROUPS.length) % 3]
    onChange(next)
    tabRefs.current.get(next)?.focus()
  }
  const handleKeyDown = (event: React.KeyboardEvent, index: number): void => {
    if (event.key === 'ArrowRight') {
      moveTo(index + 1)
    } else if (event.key === 'ArrowLeft') {
      moveTo(index - 1)
    } else if (event.key === 'Home') {
      moveTo(0)
    } else if (event.key === 'End') {
      moveTo(WORKSPACE_CLEANUP_GROUPS.length - 1)
    } else {
      return
    }
    event.preventDefault()
  }

  return (
    <div
      role="tablist"
      aria-label={t('components.workspace.cleanup.group.label', 'Workspace groups')}
      className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1"
    >
      {WORKSPACE_CLEANUP_GROUPS.map((group, index) => {
        const isActive = group === active
        const { count, selectedCount } = summaries[group]
        return (
          <button
            key={group}
            ref={(element) => {
              if (element) {
                tabRefs.current.set(group, element)
              } else {
                tabRefs.current.delete(group)
              }
            }}
            id={getWorkspaceCleanupGroupTabId(group)}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-controls={WORKSPACE_CLEANUP_GROUP_PANEL_ID}
            tabIndex={isActive ? 0 : -1}
            onClick={() => onChange(group)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              'relative inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 text-[13px] font-medium outline-none transition-colors',
              'focus-visible:rounded-sm focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60',
              isActive
                ? 'text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[1.5px] after:bg-foreground after:content-[""]'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <span>{names[group]}</span>
            <span className="inline-flex h-4.5 min-w-5 items-center justify-center gap-1 rounded-full bg-muted/50 px-1.5 text-2xs font-medium tabular-nums text-muted-foreground ring-1 ring-inset ring-border/60">
              {count}
              {!isActive && selectedCount > 0 ? (
                <span className="size-1.5 rounded-full bg-foreground" aria-hidden="true" />
              ) : null}
              {selectedCount > 0 ? (
                <span className="sr-only">
                  {t('components.workspace.cleanup.group.selected', '{{count}} selected', {
                    count: selectedCount
                  })}
                </span>
              ) : null}
            </span>
          </button>
        )
      })}
    </div>
  )
}
