import React, { useState } from 'react'
import { ChevronRight, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import NoticeHostGlyph from '../rows/NoticeHostGlyph'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getExternalWorktreeParentPath } from '../../../../../../shared/worktree/visibility/external-worktree-visibility'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { useTranslate } from '@/i18n/use-translate'
import { visibleWithOverflow } from '../../../../../../shared/list-overflow'

export type ImportedWorktreeVisibilityPreview = {
  id?: string
  displayName: string
  path?: string
  branch?: string
}

type ImportedWorktreesVisibilityLineProps = {
  /** Absent on the all-projects line, which names no single project. */
  repoDisplayName?: string
  /** Disambiguates checkouts when the project appears on multiple hosts. */
  hostContextLabel?: string
  hostContextHostId?: ExecutionHostId
  hiddenWorktrees: readonly ImportedWorktreeVisibilityPreview[]
  pending: boolean
  error: string | null
  onShow?: () => void
  onKeepHidden?: () => void
  compactDensity?: boolean
  className?: string
}

const PREVIEW_LIMIT = 3
const GROUP_LIMIT = 5

type ImportedWorktreePathGroup = {
  path: string
  worktrees: ImportedWorktreeVisibilityPreview[]
}

function getWorktreeKey(
  worktree: ImportedWorktreeVisibilityPreview,
  index: number,
  prefix: string
): string {
  return worktree.id ?? worktree.path ?? `${prefix}-${worktree.displayName}-${index}`
}

function getParentPath(path: string | undefined): string {
  return getExternalWorktreeParentPath(path)
}

export function groupWorktreesByParentPath(
  worktrees: readonly ImportedWorktreeVisibilityPreview[]
): ImportedWorktreePathGroup[] {
  const groups: ImportedWorktreePathGroup[] = []
  const groupByPath = new Map<string, ImportedWorktreePathGroup>()
  for (const worktree of worktrees) {
    const path = getParentPath(worktree.path)
    const existing = groupByPath.get(path)
    if (existing) {
      existing.worktrees.push(worktree)
      continue
    }
    const group = { path, worktrees: [worktree] }
    groupByPath.set(path, group)
    groups.push(group)
  }
  return groups
}

export default function ImportedWorktreesVisibilityLine({
  repoDisplayName,
  hostContextLabel,
  hostContextHostId,
  hiddenWorktrees,
  pending,
  error,
  onShow,
  onKeepHidden,
  compactDensity = false,
  className
}: ImportedWorktreesVisibilityLineProps): React.JSX.Element | null {
  const t = useTranslate()
  const [isExpanded, setIsExpanded] = useState(false)
  const [expandedGroupPathKeys, setExpandedGroupPathKeys] = useState<Set<string>>(new Set())
  const hiddenCount = hiddenWorktrees.length
  const worktreeGroups = groupWorktreesByParentPath(hiddenWorktrees)
  const { visible: visibleWorktreeGroups, hiddenCount: remainingGroupCount } = visibleWithOverflow(
    worktreeGroups,
    GROUP_LIMIT
  )
  // Host labels distinguish otherwise identical project notice rows.
  const repoScopeLabel =
    repoDisplayName && hostContextLabel
      ? t(
          'auto.components.sidebar.ImportedWorktreesVisibilityLine.repoOnHost',
          '{{repo}} on {{host}}',
          { repo: repoDisplayName, host: hostContextLabel }
        )
      : repoDisplayName

  if (hiddenCount === 0) {
    return null
  }

  const lineText = t(
    'auto.components.sidebar.ImportedWorktreesVisibilityLine.hiding',
    'Hiding {{count}} discovered worktrees',
    { count: hiddenCount, defaultValue_one: 'Hiding {{count}} discovered worktree' }
  )
  const keepHiddenAriaLabel = t(
    'auto.components.sidebar.ImportedWorktreesVisibilityLine.keepHiddenAriaLabel',
    'Keep {{count}} discovered worktrees hidden for {{repo}}; recover from the project menu',
    {
      count: hiddenCount,
      repo: repoScopeLabel,
      defaultValue_one:
        'Keep {{count}} discovered worktree hidden for {{repo}}; recover from the project menu'
    }
  )

  const toggleGroupExpanded = (path: string): void => {
    const key = normalizeRuntimePathForComparison(path)
    setExpandedGroupPathKeys((previous) => {
      const next = new Set(previous)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }

  return (
    <section
      aria-busy={pending}
      className={cn(
        compactDensity ? 'mx-1 my-0' : 'mx-1 my-0.5 ml-3',
        'text-worktree-sidebar-foreground',
        className
      )}
    >
      <div
        className={cn(
          'flex min-w-0 items-center gap-1.5 rounded-md text-[11px] leading-none text-muted-foreground transition-colors',
          // Why: 26px + 1px virtualizer gap matches compact 27px card pitch; ml-1 + pl-7 (32px) aligns with project titles.
          compactDensity ? 'h-[26px] min-h-[26px] pl-7 pr-1.5' : 'min-h-7 px-1.5',
          'hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground'
        )}
      >
        <span className="min-w-0 truncate">{lineText}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={pending}
          aria-expanded={isExpanded}
          aria-label={
            !repoScopeLabel
              ? lineText
              : isExpanded
                ? t(
                    'auto.components.sidebar.ImportedWorktreesVisibilityLine.collapseAriaLabel',
                    'Collapse hidden worktrees for {{repo}}',
                    { repo: repoScopeLabel }
                  )
                : t(
                    'auto.components.sidebar.ImportedWorktreesVisibilityLine.expandAriaLabel',
                    'Expand hidden worktrees for {{repo}}',
                    { repo: repoScopeLabel }
                  )
          }
          onClick={() => setIsExpanded((value) => !value)}
          className="shrink-0 rounded-[4px] text-muted-foreground hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground"
        >
          <ChevronRight
            className={cn('size-3 transition-transform', isExpanded && 'rotate-90')}
            aria-hidden="true"
          />
        </Button>
        {hostContextLabel || onKeepHidden ? (
          <span className="ml-auto flex min-w-0 shrink items-center gap-1.5">
            {hostContextLabel ? (
              <span className="inline-flex min-w-0 shrink items-center gap-1">
                {hostContextHostId ? (
                  <NoticeHostGlyph
                    hostId={hostContextHostId}
                    hostLabel={hostContextLabel}
                    keyboardFocusable
                  />
                ) : null}
                <span className="min-w-0 truncate text-[10px] leading-none text-muted-foreground">
                  {hostContextLabel}
                </span>
              </span>
            ) : null}
            {onKeepHidden ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={pending}
                    aria-label={keepHiddenAriaLabel}
                    onClick={onKeepHidden}
                    className="shrink-0 rounded-md text-muted-foreground hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t(
                    'auto.components.sidebar.ImportedWorktreesVisibilityLine.keepHiddenTooltip',
                    'Keep hidden - recover from the project menu'
                  )}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </span>
        ) : null}
      </div>

      {isExpanded ? (
        <div
          className="ml-4 mt-0.5 grid gap-1 border-l border-worktree-sidebar-border pb-1 pl-2"
          aria-label={t(
            'auto.components.sidebar.ImportedWorktreesVisibilityLine.2251d41ebb',
            'Hidden worktree groups'
          )}
        >
          {visibleWorktreeGroups.map((group) => {
            const groupExpanded = expandedGroupPathKeys.has(
              normalizeRuntimePathForComparison(group.path)
            )
            const preview = visibleWithOverflow(group.worktrees, PREVIEW_LIMIT)
            return (
              <div key={group.path} className="grid min-w-0 gap-0.5 rounded-md px-1.5 py-1">
                <div className="flex min-h-7 min-w-0 items-center gap-1.5">
                  <span className="min-w-0 flex-1 break-all font-mono text-3xs leading-4 text-muted-foreground">
                    {group.path}
                  </span>
                  <span className="shrink-0 rounded-full border border-worktree-sidebar-border px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                    {group.worktrees.length}
                  </span>
                </div>
                <ul
                  className="list-disc space-y-0.5 py-0 pl-5 pr-2 text-xs text-muted-foreground marker:text-muted-foreground"
                  aria-label={t(
                    'auto.components.sidebar.ImportedWorktreesVisibilityLine.b47ba1a9d2',
                    '{{value0}} preview',
                    { value0: group.path }
                  )}
                >
                  {(groupExpanded ? group.worktrees : preview.visible).map((worktree, index) => (
                    <li
                      key={getWorktreeKey(worktree, index, 'preview')}
                      className="min-h-6 min-w-0 py-0.5 pl-0"
                    >
                      <span className="block min-w-0 truncate font-medium">
                        {worktree.displayName}
                      </span>
                    </li>
                  ))}
                  {preview.hiddenCount > 0 ? (
                    <li className="list-none">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={pending}
                        onClick={() => toggleGroupExpanded(group.path)}
                        className="h-6 justify-start px-0 text-[11px] font-normal text-muted-foreground hover:text-worktree-sidebar-accent-foreground"
                      >
                        {groupExpanded
                          ? t(
                              'auto.components.sidebar.ImportedWorktreesVisibilityLine.294de4aeb2',
                              'Show fewer'
                            )
                          : t(
                              'auto.components.sidebar.ImportedWorktreesVisibilityLine.5a9688802a',
                              'Show {{value0}} more',
                              { value0: preview.hiddenCount }
                            )}
                      </Button>
                    </li>
                  ) : null}
                </ul>
              </div>
            )
          })}
          {remainingGroupCount > 0 ? (
            <div className="py-1 pl-7 pr-2 text-[11px] leading-4 text-muted-foreground">
              {t(
                'auto.components.sidebar.ImportedWorktreesVisibilityLine.moreLocations',
                '+ {{count}} more locations',
                { count: remainingGroupCount, defaultValue_one: '+ {{count}} more location' }
              )}
            </div>
          ) : null}
          <div className="grid gap-1 px-1.5 pb-1 pt-1">
            <p className="rounded-md bg-worktree-sidebar-accent px-2 py-1 text-[10px] font-medium leading-4 text-worktree-sidebar-accent-foreground">
              {t(
                'auto.components.sidebar.ImportedWorktreesVisibilityLine.9f4f14e821',
                'Change this later from the project menu.'
              )}
            </p>
            <div className="flex min-w-0 items-center gap-1.5">
              {onKeepHidden ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={pending}
                  onClick={onKeepHidden}
                  className="h-6 px-2 text-[11px] font-medium"
                >
                  {t(
                    'auto.components.sidebar.ImportedWorktreesVisibilityLine.ad99f4eea9',
                    'Keep hidden'
                  )}
                </Button>
              ) : null}
              {onShow ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={pending}
                  onClick={onShow}
                  className="h-6 px-2 text-[11px] font-medium"
                >
                  {t(
                    'auto.components.sidebar.ImportedWorktreesVisibilityLine.b7a87dc32f',
                    'Show worktree'
                  )}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="px-1.5 pb-1 pt-0.5 text-[11px] leading-4 text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}

export type { ImportedWorktreesVisibilityLineProps }
