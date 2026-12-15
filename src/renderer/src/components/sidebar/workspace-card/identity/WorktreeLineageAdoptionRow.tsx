import React from 'react'
import { Check, EyeOff, X } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { unnestWorktrees } from '../../workspace-actions/parenting/worktree-unnest'

/**
 * A discovered worktree that appears only because an agent of its parent worked in it. Inferred
 * links ask the person to confirm; "Not related" detaches it and hides it again in its project.
 */
export function WorktreeLineageAdoptionRow({
  worktree,
  repo
}: {
  worktree: Pick<Worktree, 'id' | 'hostId' | 'lineageAdoptedAt'>
  repo: Repo | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const lineage = useAppStoreKey('worktreeLineageById', (lineage) => lineage[worktree.id])
  const updateWorktreeLineage = appStoreActions.updateWorktreeLineage
  if (worktree.lineageAdoptedAt === undefined || !lineage) {
    return null
  }
  const inferred = lineage.capture.confidence === 'inferred'
  const projectName = repo?.displayName ?? ''
  const hiddenLabel = t(
    'auto.components.sidebar.WorktreeLineageAdoptionRow.hiddenInProject',
    'Hidden in {{project}}',
    { project: projectName }
  )

  const confirm = (): void => {
    updateWorktreeLineage(worktree.id, {
      parentWorktreeId: lineage.parentWorktreeId,
      ...(worktree.hostId ? { executionHostId: worktree.hostId } : {})
    }).catch((error: unknown) => {
      console.error('Failed to confirm workspace parent:', error)
      toast.error(
        t(
          'auto.components.sidebar.WorktreeLineageAdoptionRow.confirmFailed',
          'Failed to confirm parent workspace'
        )
      )
    })
  }

  return (
    <div className="mt-1 flex min-w-0 items-center gap-1 text-[11px] leading-none text-muted-foreground">
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className="inline-flex min-w-3 items-center gap-1 overflow-hidden"
            aria-label={hiddenLabel}
          >
            <EyeOff className="size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{hiddenLabel}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          {t(
            'auto.components.sidebar.WorktreeLineageAdoptionRow.hiddenTooltip',
            'Discovered worktree shown here because an agent of this parent worked in it'
          )}
        </TooltipContent>
      </Tooltip>
      {inferred ? (
        <>
          <span className="min-w-0 truncate rounded-[4px] border border-dashed border-border px-1 py-0.5 text-[10px]">
            {t('auto.components.sidebar.WorktreeLineageAdoptionRow.inferred', 'inferred')}
          </span>
          <span className="ml-auto inline-flex shrink-0 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(
                    'auto.components.sidebar.WorktreeLineageAdoptionRow.confirmParent',
                    'Confirm parent'
                  )}
                  onClick={(event) => {
                    event.stopPropagation()
                    confirm()
                  }}
                >
                  <Check className="size-3" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t(
                  'auto.components.sidebar.WorktreeLineageAdoptionRow.confirmParent',
                  'Confirm parent'
                )}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(
                    'auto.components.sidebar.WorktreeLineageAdoptionRow.notRelated',
                    'Not related'
                  )}
                  onClick={(event) => {
                    event.stopPropagation()
                    void unnestWorktrees([worktree], updateWorktreeLineage)
                  }}
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t(
                  'auto.components.sidebar.WorktreeLineageAdoptionRow.notRelatedTooltip',
                  'Not related - hide it again in its project'
                )}
              </TooltipContent>
            </Tooltip>
          </span>
        </>
      ) : null}
    </div>
  )
}
