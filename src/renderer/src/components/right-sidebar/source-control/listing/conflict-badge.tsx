import React from 'react'
import { CircleCheck, TriangleAlert } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { getLocalizedConflictKindLabel } from './conflict-label'

function conflictBadgeAriaLabel(
  unresolved: boolean,
  kindLabel: string | null,
  t: Translate = translate
): string {
  if (unresolved) {
    return kindLabel
      ? t(
          'auto.components.right.sidebar.SourceControl.unresolvedConflictOfKind',
          'Unresolved conflict ({{kind}})',
          {
            kind: kindLabel
          }
        )
      : t('auto.components.right.sidebar.SourceControl.unresolvedConflict', 'Unresolved conflict')
  }
  return kindLabel
    ? t(
        'auto.components.right.sidebar.SourceControl.locallyResolvedConflictOfKind',
        'Conflict resolved locally ({{kind}})',
        {
          kind: kindLabel
        }
      )
    : t(
        'auto.components.right.sidebar.SourceControl.locallyResolvedConflict',
        'Conflict resolved locally'
      )
}

export function ConflictBadge({ entry }: { entry: GitStatusEntry }): React.JSX.Element {
  const t = useTranslate()
  const isUnresolvedConflict = entry.conflictStatus === 'unresolved'
  const conflictKindLabel = entry.conflictKind
    ? getLocalizedConflictKindLabel(entry.conflictKind, t)
    : null
  const Icon = isUnresolvedConflict ? TriangleAlert : CircleCheck
  // Icon only: a text pill got clipped mid-word by the row's hover action strip.
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            role="status"
            aria-label={conflictBadgeAriaLabel(isUnresolvedConflict, conflictKindLabel, t)}
            className={cn(
              'inline-flex shrink-0 items-center',
              isUnresolvedConflict ? 'text-destructive' : 'text-emerald-700 dark:text-emerald-400'
            )}
          >
            <Icon className="size-3.5" aria-hidden="true" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="left" sideOffset={6}>
          {isUnresolvedConflict
            ? t('auto.components.right.sidebar.SourceControl.31f6d46278', 'Unresolved')
            : t(
                'auto.components.right.sidebar.SourceControl.03194cfff4',
                'Local session state derived from a conflict you opened here.'
              )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
