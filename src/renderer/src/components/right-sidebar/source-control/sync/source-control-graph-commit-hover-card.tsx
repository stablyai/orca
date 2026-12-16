import React, { useEffect, useState } from 'react'
import { Clock, GitCommitHorizontal, UserRound } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import type {
  GitHistoryItem,
  GitHistoryItemStatistics
} from '../../../../../../shared/git/history/git-history-types'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { shortCommitId } from '../panel/change-scope'
import { formatGitHistoryAge, formatGitHistoryTimestamp } from './git-history-format'
import { SourceControlGraphReferenceBadge } from './source-control-graph-reference-badge'

function CommitStatistics({
  statistics
}: {
  statistics: GitHistoryItemStatistics
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 border-t border-border/60 pt-2 text-xs tabular-nums">
      <span className="text-popover-foreground/85">
        {t('gitGraph.filesChanged', '{{count}} files changed', {
          count: statistics.files,
          defaultValue_one: '{{count}} file changed'
        })}
      </span>
      <span aria-hidden="true" className="text-popover-foreground/45">
        ·
      </span>
      <span className="text-[color:var(--git-decoration-added)]">
        {t('gitGraph.insertions', '{{count}} insertions(+)', {
          count: statistics.insertions,
          defaultValue_one: '{{count}} insertion(+)'
        })}
      </span>
      <span aria-hidden="true" className="text-popover-foreground/45">
        ·
      </span>
      <span className="text-[color:var(--git-decoration-deleted)]">
        {t('gitGraph.deletions', '{{count}} deletions(-)', {
          count: statistics.deletions,
          defaultValue_one: '{{count}} deletion(-)'
        })}
      </span>
    </div>
  )
}

export function SourceControlGraphCommitHoverCard({
  item,
  currentRefId,
  loadCommitFiles,
  children
}: {
  item: GitHistoryItem
  currentRefId?: string
  loadCommitFiles: (item: GitHistoryItem) => Promise<GitBranchChangeEntry[]>
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [open, setOpen] = useState(false)
  const [statistics, setStatistics] = useState(item.statistics)
  const messageBody = item.message.startsWith(item.subject)
    ? item.message.slice(item.subject.length).trim()
    : item.message
  const relativeTime = formatGitHistoryAge(item.timestamp, intlLocale)
  const absoluteTime = formatGitHistoryTimestamp(item.timestamp, intlLocale)
  const timeLabel =
    relativeTime && absoluteTime
      ? `${relativeTime} (${absoluteTime})`
      : relativeTime || absoluteTime
  const references = item.references ?? []

  useEffect(() => {
    if (!open || statistics) {
      return
    }
    let active = true
    // 为什么：文件统计是悬停附加信息，读取失败时保留提交基本信息即可。
    void loadCommitFiles(item)
      .then((entries) => {
        if (!active) {
          return
        }
        setStatistics({
          files: entries.length,
          insertions: entries.reduce((total, entry) => total + (entry.added ?? 0), 0),
          deletions: entries.reduce((total, entry) => total + (entry.removed ?? 0), 0)
        })
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [item, loadCommitFiles, open, statistics])

  return (
    <HoverCard openDelay={250} closeDelay={120} onOpenChange={setOpen}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        side="left"
        align="center"
        sideOffset={8}
        variant="workspace-details"
        className="max-h-[min(42rem,var(--radix-hover-card-content-available-height))] w-[23rem] max-w-[calc(100vw-2rem)]"
      >
        <div className="space-y-3">
          {item.author || timeLabel ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              {item.author ? (
                <span
                  className="inline-flex min-w-0 items-center gap-1 font-semibold text-popover-foreground"
                  title={item.authorEmail ? `${item.author} <${item.authorEmail}>` : item.author}
                >
                  <UserRound
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-popover-foreground/70"
                  />
                  <span className="truncate">{item.author}</span>
                </span>
              ) : null}
              {timeLabel ? (
                <span
                  className="inline-flex items-center gap-1 text-popover-foreground/80"
                  title={absoluteTime}
                >
                  <Clock aria-hidden="true" className="size-3.5 shrink-0" />
                  <span>{timeLabel}</span>
                </span>
              ) : null}
            </div>
          ) : null}
          <div className="space-y-1.5">
            <p className="break-words text-sm font-semibold leading-5 text-popover-foreground">
              {item.subject}
            </p>
            {messageBody ? (
              <p className="whitespace-pre-wrap break-words text-xs leading-5 text-popover-foreground/85">
                {messageBody}
              </p>
            ) : null}
          </div>
        </div>
        {statistics ? <CommitStatistics statistics={statistics} /> : null}
        {references.length > 0 ? (
          <div className="mt-2 border-t border-border/60 pt-2">
            <div className="mb-1.5 text-2xs font-medium uppercase tracking-wider text-popover-foreground/75">
              {t('gitGraph.references', 'Branches & tags')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {references.map((reference) => (
                <SourceControlGraphReferenceBadge
                  key={reference.id}
                  reference={reference}
                  currentRefId={currentRefId}
                />
              ))}
            </div>
          </div>
        ) : null}
        <div className="mt-2 flex items-center gap-1.5 border-t border-border/60 pt-2 text-xs">
          <GitCommitHorizontal
            aria-hidden="true"
            className="size-3.5 shrink-0 text-popover-foreground/70"
          />
          <span className="font-mono text-2xs text-popover-foreground/85" title={item.id}>
            {shortCommitId(item)}
          </span>
          <CopyTextButton
            text={item.id}
            label={t('gitGraph.copyHash', 'Copy commit hash')}
            size="icon-xs"
          />
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}
