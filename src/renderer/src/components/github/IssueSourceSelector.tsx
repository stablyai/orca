import React from 'react'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import type { IssueSourcePreference } from '../../../../shared/repository/repo-types'
import { sameGitHubOwnerRepo } from '@/components/github/IssueSourceIndicator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

export type IssueSourceSelectorProps = {
  /** Unset preferences behave as auto; untouched repos omit the stored key. */
  preference: IssueSourcePreference | undefined
  origin: GitHubOwnerRepo | null
  /** Pass upstream independently of the effective preference so choosing origin cannot hide the control. */
  upstream: GitHubOwnerRepo | null
  /** Persist explicit choices, including clicks on the auto-selected pill, so topology changes cannot move selection. */
  onChange: (preference: 'upstream' | 'origin') => void
  disabled?: boolean
  className?: string
  /** Compact shows U/O with slug tooltips; labeled is the Tasks-header default. */
  density?: 'labeled' | 'compact'
  /** Omit redundant source tooltips on issue-only surfaces; mixed issue/PR views need the routing caveat. */
  suppressTooltip?: boolean
  /** The listed issues' resolved source; when given, the tooltip names it instead of predicting from the pill. */
  issueSource?: GitHubOwnerRepo | null
}

type PillState = 'active' | 'inactive'

function segmentClass(state: PillState, disabled: boolean | undefined): string {
  return cn(
    // Inner segments use background state without doubling the enclosing chip’s border.
    'inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium transition',
    state === 'active'
      ? 'bg-foreground/10 text-foreground'
      : 'bg-transparent text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
    disabled ? 'cursor-not-allowed opacity-60 hover:bg-transparent hover:text-muted-foreground' : ''
  )
}

// Share the outer pill styling with Tasks-header repo labels and static source indicators.
export const issueSourceChipClass =
  'inline-flex items-center gap-1 rounded border border-border/50 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground'

/** A rendered auto selector has upstream available, so the heuristic selects it. */
export function effectiveIssueSource(
  preference: IssueSourcePreference | undefined
): 'upstream' | 'origin' {
  return preference === 'origin' ? 'origin' : 'upstream'
}

/** Hide identical/unresolved sources; auto highlights the heuristic choice, while every click pins an explicit source. */
export default function IssueSourceSelector({
  preference,
  origin,
  upstream,
  onChange,
  disabled,
  className,
  density = 'labeled',
  suppressTooltip = false,
  issueSource
}: IssueSourceSelectorProps): React.JSX.Element | null {
  const t = useTranslate()
  if (!origin || !upstream) {
    return null
  }
  if (sameGitHubOwnerRepo(origin, upstream)) {
    return null
  }

  const effective = effectiveIssueSource(preference)

  // An auto-selected pill still needs an explicit write; skip only an already persisted match.
  const persistedMatches = (target: 'upstream' | 'origin'): boolean => preference === target

  const group = (
    <div
      role="group"
      aria-label={t('auto.components.github.IssueSourceSelector.787c970baf', 'Issue source')}
      className={cn(
        'inline-flex items-center overflow-hidden rounded border border-border/40',
        className
      )}
    >
      <button
        type="button"
        aria-pressed={effective === 'upstream'}
        disabled={disabled}
        onClick={() => {
          if (disabled || persistedMatches('upstream')) {
            return
          }
          onChange('upstream')
        }}
        className={segmentClass(effective === 'upstream' ? 'active' : 'inactive', disabled)}
      >
        {density === 'compact'
          ? 'U'
          : t('auto.components.github.IssueSourceSelector.30b2c9df91', 'Upstream')}
      </button>
      <button
        type="button"
        aria-pressed={effective === 'origin'}
        disabled={disabled}
        onClick={() => {
          if (disabled || persistedMatches('origin')) {
            return
          }
          onChange('origin')
        }}
        className={cn(
          segmentClass(effective === 'origin' ? 'active' : 'inactive', disabled),
          'border-l border-border/40'
        )}
      >
        {density === 'compact'
          ? 'O'
          : t('auto.components.github.IssueSourceSelector.51d1608920', 'Origin')}
      </button>
    </div>
  )

  const shownIssueSource =
    issueSource === undefined ? (effective === 'upstream' ? upstream : origin) : issueSource
  // Let issue-only callers omit the tooltip without coupling this control to page identity.
  if (suppressTooltip) {
    return group
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{group}</TooltipTrigger>
      {shownIssueSource && (
        <TooltipContent side="bottom" sideOffset={4} className="max-w-[260px]">
          <Trans
            i18n={i18n}
            defaults={t(
              'auto.components.github.IssueSourceSelector.showingIssuesFromRepo',
              'Showing issues from <repo/>'
            )}
            components={{
              repo: (
                <span className="font-mono">{`${shownIssueSource.owner}/${shownIssueSource.repo}`}</span>
              )
            }}
          />
        </TooltipContent>
      )}
    </Tooltip>
  )
}
