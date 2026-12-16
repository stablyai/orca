import React, { useState } from 'react'
import { Copy, RefreshCw, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { buildMergeabilityRecalculationCommands } from './conflict-summary'
import { copyText } from '../review-data/use-pull-request-sidebar-details'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { PropertyRow } from './pull-request-property-grid'

const VISIBLE_FILES = 3
const ACT_BTN = { type: 'button', variant: 'outline', size: 'xs' } as const

export function ConflictsPropertyRow({
  model
}: {
  model: Omit<ChecksPanelActiveContentModel, 'titleInputRef'>
}): React.JSX.Element {
  const t = useTranslate()
  const [showAll, setShowAll] = useState(false)
  const cs = model.activeConflictReview?.conflictSummary
  const files = cs?.files ?? []
  const behind = cs?.commitsBehind ?? 0
  const clean = cs?.localMergeState === 'clean'
  const base = model.pr?.baseRefName ?? model.activeReview?.baseRefName ?? 'main'
  const lead = files.length
    ? t('pullRequestSidebar.conflictsInFiles', 'Conflicts in {{count}} files', {
        count: files.length,
        defaultValue_one: 'Conflicts in {{count}} file'
      })
    : t('auto.components.rightSidebar.parentPrChecks.rowSummary.mergeConflicts', 'Merge conflicts')
  const empty =
    model.isRefreshing || model.conflictDetailsRefreshing
      ? t(
          'auto.components.right.sidebar.checks.panel.content.73d0675356',
          'Refreshing conflict details…'
        )
      : clean
        ? t(
            'auto.components.right.sidebar.checks.panel.content.f5bc5c4cf1',
            'The hosting provider reports conflicts, but local Git did not reproduce them. Refresh the review or push the branch to recalculate mergeability.'
          )
        : t(
            'auto.components.right.sidebar.checks.panel.content.ae8a04ef17',
            'Conflict file details are unavailable'
          )
  const cmds = clean
    ? buildMergeabilityRecalculationCommands()
    : `git fetch origin\ngit merge origin/${base}`
  const shown = showAll ? files : files.slice(0, VISIBLE_FILES)
  return (
    <PropertyRow
      icon={<TriangleAlert className="text-status-warning" />}
      label={t('auto.components.github.pr.merge.state.7e8bbe3cd7', 'Conflicts')}
      className="min-h-7 min-w-0 py-0.5 text-xs"
    >
      <div className="flex min-h-6 items-center">
        <span>
          <span className="font-medium text-status-warning-text">{lead}</span>
          {behind > 0 && (
            <span className="text-muted-foreground">
              {' · '}
              {t('pullRequestSidebar.commitsBehindShort', '{{count}} behind', { count: behind })}
            </span>
          )}
        </span>
      </div>
      {files.length ? (
        shown.map((f) => (
          // Why: <wbr> after each slash lets long paths wrap at directory boundaries first.
          <div key={f} className="break-words font-mono text-xs leading-5 text-foreground">
            {f.split('/').map((part, i, parts) => (
              <React.Fragment key={i}>
                {part}
                {i < parts.length - 1 && (
                  <>
                    /<wbr />
                  </>
                )}
              </React.Fragment>
            ))}
          </div>
        ))
      ) : (
        <div className="leading-5 text-muted-foreground">{empty}</div>
      )}
      {files.length > shown.length && (
        <button
          type="button"
          className="h-6 cursor-pointer rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => setShowAll(true)}
        >
          {t('pullRequestSidebar.showMoreCount', 'Show {{count}} more', {
            count: files.length - shown.length
          })}
        </button>
      )}
      {cs?.baseCommit && (
        <div className="font-mono text-xs leading-5 text-muted-foreground">
          {t('pullRequestSidebar.baseCommit', 'base {{sha}}', { sha: cs.baseCommit })}
        </div>
      )}
      <div className="mt-1 flex flex-wrap gap-1.5">
        <Button
          {...ACT_BTN}
          disabled={model.isSyncingBranch || !model.activeWorktree?.path}
          onClick={() => void model.handleSyncBranch()}
        >
          <RefreshCw
            className={cn(
              'size-3',
              model.isSyncingBranch && 'animate-spin motion-reduce:animate-none'
            )}
          />
          {t('auto.components.right.sidebar.ChecksPanel.sync.branch', 'Sync Branch')}
        </Button>
        <Button
          {...ACT_BTN}
          onClick={() => copyText(cmds, t('pullRequestSidebar.commandsCopied', 'Commands copied'))}
        >
          <Copy className="size-3" />
          {t('auto.components.right.sidebar.checks.panel.content.084c516efb', 'Copy Commands')}
        </Button>
      </div>
    </PropertyRow>
  )
}
