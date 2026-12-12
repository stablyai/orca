import React from 'react'
import { Check, GitBranch } from 'lucide-react'
import { ConflictTriageStrip } from '@/components/right-sidebar/checks-panel/presentation/triage-strip'
import {
  ConflictingFilesSection,
  MergeConflictNotice
} from '@/components/right-sidebar/checks-panel/presentation/conflict-summary'
import { GitHubPRStackMap } from '@/components/right-sidebar/hosted-review/provider-actions/GitHubPRStackMap'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
import { useTranslate } from '@/i18n/use-translate'

export function PullRequestTabBranchPopover({
  model
}: {
  model: ChecksPanelActiveContentModel
}): React.JSX.Element | null {
  const t = useTranslate()
  const { activeConflictReview, activeReview, pr } = model
  if (!activeReview) {
    return null
  }

  const stack = activeReview.provider === 'github' ? pr?.stack : undefined
  const commitsBehind = activeReview.conflictSummary?.commitsBehind ?? 0
  const hasTopSection = Boolean(activeConflictReview) || activeReview.state !== 'merged'

  return (
    <div className="scrollbar-sleek max-h-[min(65vh,520px)] overflow-y-auto">
      {activeConflictReview ? (
        <>
          {model.sourceControlAiActionsVisible ? (
            <ConflictTriageStrip
              reviewKind={activeReview.provider === 'gitlab' ? 'MR' : 'PR'}
              isResolvingConflictsWithAI={model.isResolvingConflictsWithAI}
              onResolveConflictsWithAI={() => void model.handleResolveConflictsWithAI()}
              resolveConflictsDisabled={Boolean(model.aiActionDisabledReason)}
              resolveConflictsDisabledReason={model.aiActionDisabledReason}
            />
          ) : null}
          <ConflictingFilesSection pr={activeConflictReview} />
          <MergeConflictNotice
            pr={activeConflictReview}
            isRefreshingConflictDetails={model.isRefreshing || model.conflictDetailsRefreshing}
          />
        </>
      ) : activeReview.state !== 'merged' ? (
        <div className="px-3 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-foreground">
            {commitsBehind > 0 ? (
              <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <Check className="size-3.5 shrink-0 text-status-success" />
            )}
            <span>
              {commitsBehind > 0
                ? t(
                    'auto.components.right.sidebar.checks.panel.content.commitsBehind',
                    '{{count}} commits behind',
                    {
                      count: commitsBehind,
                      defaultValue_one: '{{count}} commit behind'
                    }
                  )
                : t('pullRequestTab.branch.noConflicts', 'No merge conflicts')}
            </span>
          </div>
          {activeReview.baseRefName ? (
            <div className="mt-1 pl-5.5 font-mono text-[11px] text-muted-foreground">
              {activeReview.baseRefName}
            </div>
          ) : null}
        </div>
      ) : null}
      {stack && pr ? (
        <div className={hasTopSection ? 'border-t border-border p-2' : 'p-2'}>
          <GitHubPRStackMap
            stack={stack}
            currentPRNumber={pr.number}
            onOpenPullRequest={model.handleOpenStackPR}
            defaultOpen
          />
        </div>
      ) : null}
    </div>
  )
}
