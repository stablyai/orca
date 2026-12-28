import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'
import { Check } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '#shared/worktree/types'
import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status/presentation/workspace-status'
import { translateWorkspaceBoardStatusLabel } from '../../workspace-status/presentation/workspace-board-status-label'

function resolveSharedCurrentStatus(
  targets: readonly Worktree[],
  statusesForWorktree: (worktree: Worktree) => readonly WorkspaceStatusDefinition[]
): string {
  const [first, ...rest] = targets
  if (!first) {
    return ''
  }
  const status = getWorkspaceStatus(first, statusesForWorktree(first))
  return rest.every((item) => getWorkspaceStatus(item, statusesForWorktree(item)) === status)
    ? status
    : ''
}

function initialSelectedStatusIndex(
  statuses: readonly WorkspaceStatusDefinition[],
  currentStatus: string
): number {
  const index = statuses.findIndex((status) => status.id === currentStatus)
  return Math.max(index, 0)
}

export function WorktreeStatusShortcutPicker({
  open,
  onOpenChange,
  targets,
  workspaceStatuses,
  statusesForWorktree,
  onSelectStatus
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  targets: readonly Worktree[]
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  statusesForWorktree: (worktree: Worktree) => readonly WorkspaceStatusDefinition[]
  onSelectStatus: (statusId: WorkspaceStatus) => void
}): React.JSX.Element {
  const t = useTranslate()
  const currentStatus = resolveSharedCurrentStatus(targets, statusesForWorktree)
  const [highlightIndex, setHighlightIndex] = useState(() =>
    initialSelectedStatusIndex(workspaceStatuses, currentStatus)
  )
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([])
  const closedByPointerOutsideRef = useRef(false)
  const safeIndex =
    workspaceStatuses.length === 0
      ? 0
      : Math.min(Math.max(0, highlightIndex), workspaceStatuses.length - 1)
  const isMulti = targets.length > 1

  useEffect(() => {
    if (!open) {
      return
    }
    closedByPointerOutsideRef.current = false
    const activeButton = optionRefs.current[safeIndex]
    if (!activeButton) {
      return
    }
    if (document.activeElement !== activeButton) {
      activeButton.focus({ preventScroll: true })
    }
    activeButton.scrollIntoView({ block: 'nearest' })
  }, [open, safeIndex])

  const choose = useCallback(
    (statusId: WorkspaceStatus) => {
      onSelectStatus(statusId)
      onOpenChange(false)
    },
    [onOpenChange, onSelectStatus]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (workspaceStatuses.length === 0 || !target?.closest('[role="listbox"]')) {
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'j') {
        event.preventDefault()
        setHighlightIndex((current) => (current + 1) % workspaceStatuses.length)
      } else if (event.key === 'ArrowUp' || event.key === 'k') {
        event.preventDefault()
        setHighlightIndex(
          (current) => (current - 1 + workspaceStatuses.length) % workspaceStatuses.length
        )
      } else if (event.key === 'Enter') {
        const chosen = workspaceStatuses[safeIndex]
        if (chosen) {
          event.preventDefault()
          choose(chosen.id)
        }
      } else if (/^[1-9]$/.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const digitIndex = Number(event.key) - 1
        const chosen = workspaceStatuses[digitIndex]
        if (chosen) {
          event.preventDefault()
          choose(chosen.id)
        }
      }
    },
    [choose, safeIndex, workspaceStatuses]
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="compact"
        scrollable
        className="sm:max-w-[300px]"
        onKeyDown={handleKeyDown}
        onPointerDownOutside={() => {
          closedByPointerOutsideRef.current = true
        }}
        onCloseAutoFocus={(event) => {
          if (closedByPointerOutsideRef.current) {
            closedByPointerOutsideRef.current = false
            return
          }
          event.preventDefault()
          document.querySelector<HTMLElement>('[data-worktree-sidebar]')?.focus()
        }}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle size="compact">
            {isMulti
              ? t('auto.components.sidebar.WorktreeContextMenu.56cde9e8e6', 'Move Statuses To')
              : t('auto.components.sidebar.WorktreeContextMenu.84cdbb7e30', 'Move to Status')}
          </DialogTitle>
        </DialogHeader>
        <div role="listbox" className="mt-2 flex flex-col gap-0.5">
          {workspaceStatuses.map((status, index) => {
            const meta = getWorkspaceStatusVisualMeta(status, t)
            const active = index === safeIndex
            const checked = currentStatus === status.id
            return (
              <button
                key={status.id}
                ref={(node) => {
                  optionRefs.current[index] = node
                }}
                type="button"
                role="option"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                autoFocus={active}
                onFocus={() => setHighlightIndex(index)}
                onMouseEnter={() => setHighlightIndex(index)}
                onClick={() => choose(status.id)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors outline-none',
                  active ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-accent/60'
                )}
              >
                <meta.icon className={cn('size-3.5 shrink-0', meta.tone)} />
                <span className="min-w-0 flex-1 truncate">
                  {translateWorkspaceBoardStatusLabel(status)}
                </span>
                {checked && <Check className="size-3.5 shrink-0 text-muted-foreground" />}
                {index < 9 && (
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                    {index + 1}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
