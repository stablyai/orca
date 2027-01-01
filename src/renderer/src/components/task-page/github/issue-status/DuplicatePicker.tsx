import React, { useMemo, useState } from 'react'
import { ChevronLeft, CircleDot, Copy, Search, type LucideIcon } from 'lucide-react'

import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useGitHubDuplicateIssueCandidates } from '@/components/github/github-duplicate-issue-candidates'
import {
  getTaskPageGitHubDuplicateCandidates,
  getTaskPageGitHubDuplicateTargetErrorMessage,
  validateTaskPageGitHubDuplicateTarget
} from './task-page-github-status-actions'

/** Mount only while shown: unmounting is what clears the search and its error. */
export function TaskPageGitHubDuplicatePicker({
  item,
  title,
  ClosedIssueIcon,
  onPick,
  onBack
}: {
  item: GitHubWorkItem
  title: string
  ClosedIssueIcon: LucideIcon
  onPick: (duplicateOf: number) => void
  onBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [search, setSearch] = useState('')
  const [error, setError] = useState<string | null>(null)
  const loadedCandidates = useGitHubDuplicateIssueCandidates(item)
  const candidates = useMemo(
    () => getTaskPageGitHubDuplicateCandidates(loadedCandidates, item.number, search),
    [loadedCandidates, item.number, search]
  )
  const typedTarget = validateTaskPageGitHubDuplicateTarget(search, item.number)
  const directTarget =
    typedTarget.ok && !candidates.some((candidate) => candidate.number === typedTarget.duplicateOf)
      ? typedTarget.duplicateOf
      : null
  const pick = (target: string): void => {
    const validation = validateTaskPageGitHubDuplicateTarget(target, item.number)
    if (validation.ok) {
      onPick(validation.duplicateOf)
      return
    }
    setError(getTaskPageGitHubDuplicateTargetErrorMessage(validation, translate))
  }
  const searchPlaceholder = t('auto.components.TaskPage.searchIssues', 'Search issues')
  return (
    <div>
      <div className="flex items-center gap-2 px-1 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="size-7"
          onClick={onBack}
          aria-label={t('auto.components.TaskPage.backToCloseReasons', 'Back')}
        >
          <ChevronLeft className="size-4" />
        </Button>
        <span className="min-w-0 truncate text-[12px] font-semibold">{title}</span>
      </div>
      <div className="relative px-1 pb-2">
        <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
        <Input
          autoFocus
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              pick(search)
            }
          }}
          aria-label={searchPlaceholder}
          placeholder={searchPlaceholder}
          className="h-9 pl-8 text-[12px]"
          aria-invalid={error ? true : undefined}
        />
      </div>
      {error ? <p className="px-2 pb-2 text-[11px] text-destructive">{error}</p> : null}
      <div className="scrollbar-sleek max-h-72 overflow-y-auto pr-1">
        {directTarget ? (
          <button
            type="button"
            onClick={() => pick(String(directTarget))}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left hover:bg-accent"
          >
            <Copy className="size-4 text-primary" />
            <span className="min-w-0 flex-1 text-[12px] font-medium">
              {t('auto.components.TaskPage.useIssueNumber', 'Use issue #{{value0}}', {
                value0: directTarget
              })}
            </span>
          </button>
        ) : null}
        {candidates.map((candidate) => (
          <button
            key={`${candidate.repoId}:${candidate.number}`}
            type="button"
            onClick={() => pick(String(candidate.number))}
            className="flex w-full items-start gap-2 rounded-sm px-2 py-2 text-left hover:bg-accent"
          >
            {candidate.state === 'closed' ? (
              <ClosedIssueIcon className="mt-0.5 size-4 shrink-0 text-primary" />
            ) : (
              <CircleDot className="mt-0.5 size-4 shrink-0 text-emerald-500" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-[12px] font-medium leading-snug">{candidate.title}</span>
            </span>
            <span className="shrink-0 text-[12px] text-muted-foreground">#{candidate.number}</span>
          </button>
        ))}
        {!directTarget && candidates.length === 0 ? (
          <p className="px-2 py-3 text-[12px] text-muted-foreground">
            {t('auto.components.TaskPage.noMatchingIssuesLoaded', 'No matching issues loaded.')}
          </p>
        ) : null}
      </div>
    </div>
  )
}
