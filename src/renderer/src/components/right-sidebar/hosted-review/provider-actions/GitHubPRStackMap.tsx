import { useMemo, useState } from 'react'
import { ChevronDown, GitBranch, GitPullRequest } from 'lucide-react'
import type {
  GitHubPRStack,
  GitHubPRStackEntry
} from '#shared/github/pull-requests/pull-request-types'
import { cn } from '@/lib/class-names'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export type GitHubPRStackMapNavigationModifiers = Pick<
  React.MouseEvent<HTMLButtonElement>,
  'metaKey' | 'ctrlKey' | 'shiftKey'
>

function stackEntryStatus(entry: GitHubPRStackEntry, t: Translate = translate): string {
  if (entry.state === 'merged') {
    return t('auto.components.right.sidebar.GitHubPRStackMap.8a9bdc36c0', 'merged')
  }
  if (entry.state === 'closed') {
    return t('auto.components.right.sidebar.GitHubPRStackMap.3511405914', 'closed')
  }
  if (entry.state === 'draft') {
    return t('auto.components.right.sidebar.GitHubPRStackMap.568c647ccd', 'draft')
  }
  if (entry.mergeable === 'CONFLICTING') {
    return t('auto.components.right.sidebar.GitHubPRStackMap.bea9ade223', 'conflicts')
  }
  if (entry.checksStatus === 'failure') {
    return t('auto.components.right.sidebar.GitHubPRStackMap.838aadf512', 'checks failed')
  }
  if (entry.checksStatus === 'pending') {
    return t('auto.components.right.sidebar.GitHubPRStackMap.316039b5db', 'checks pending')
  }
  if (entry.reviewDecision === 'CHANGES_REQUESTED') {
    return t('auto.components.right.sidebar.GitHubPRStackMap.4b1e5ee9d3', 'changes requested')
  }
  if (entry.reviewDecision === 'REVIEW_REQUIRED') {
    return t('auto.components.right.sidebar.GitHubPRStackMap.9a17b5255c', 'review needed')
  }
  if (entry.reviewDecision === 'APPROVED') {
    return t('auto.components.right.sidebar.GitHubPRStackMap.d3d97cf3f2', 'approved')
  }
  return t('auto.components.right.sidebar.GitHubPRStackMap.e6cb964305', 'open')
}

export function GitHubPRStackMap({
  stack,
  currentPRNumber,
  onOpenPullRequest
}: {
  stack: GitHubPRStack
  currentPRNumber: number
  onOpenPullRequest: (url: string, modifiers: GitHubPRStackMapNavigationModifiers) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const entries = useMemo(
    () => [...(stack.entries ?? [])].sort((a, b) => b.position - a.position),
    [stack.entries]
  )
  const longestNumber = Math.max(0, ...entries.map((entry) => String(entry.number).length))

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="overflow-hidden rounded-md border border-border"
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-left text-[11px] hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          aria-label={
            open
              ? t(
                  'auto.components.right.sidebar.GitHubPRStackMap.7737bd66be',
                  'Collapse stack #{{value0}}',
                  { value0: stack.number }
                )
              : t(
                  'auto.components.right.sidebar.GitHubPRStackMap.0c1645ebd0',
                  'Expand stack #{{value0}}',
                  { value0: stack.number }
                )
          }
        >
          <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-wrap gap-x-2">
            <span className="shrink-0 whitespace-nowrap font-semibold text-foreground">
              {t('auto.components.right.sidebar.GitHubPRStackMap.e3ee2daa32', 'Stack #{{value0}}', {
                value0: stack.number
              })}
            </span>
            <span className="max-w-full truncate text-muted-foreground">
              {t(
                'auto.components.right.sidebar.GitHubPRStackMap.cb440931b7',
                '{{value0}} of {{value1}} · {{value2}}',
                { value0: stack.position, value1: stack.size, value2: stack.baseRefName }
              )}
            </span>
          </span>
          <ChevronDown
            className={cn(
              'ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
              open && 'rotate-180'
            )}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t border-border">
        {entries.length > 0 ? (
          <div className="py-1">
            {entries.map((entry) => {
              const current = entry.number === currentPRNumber
              return (
                <button
                  key={entry.number}
                  type="button"
                  data-stack-pr-number={entry.number}
                  data-current={current ? 'true' : undefined}
                  className={cn(
                    'flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-left text-[11px] hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                    current && 'bg-accent'
                  )}
                  onClick={(event) =>
                    onOpenPullRequest(entry.url, {
                      metaKey: event.metaKey,
                      ctrlKey: event.ctrlKey,
                      shiftKey: event.shiftKey
                    })
                  }
                >
                  <span
                    className="shrink-0 font-medium tabular-nums text-foreground"
                    style={{ minWidth: `${longestNumber + 1}ch` }}
                  >
                    #{entry.number}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-foreground">{entry.title}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {stackEntryStatus(entry, t)}
                  </span>
                </button>
              )
            })}
            <div className="flex items-center gap-2 px-2 py-1.5 text-[11px] text-muted-foreground">
              <GitBranch className="size-3.5 shrink-0" />
              <span className="truncate">{stack.baseRefName}</span>
            </div>
          </div>
        ) : (
          <div className="px-2 py-2 text-[11px] text-muted-foreground">
            {t(
              'auto.components.right.sidebar.GitHubPRStackMap.525259fa17',
              'Stack details are temporarily unavailable.'
            )}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
