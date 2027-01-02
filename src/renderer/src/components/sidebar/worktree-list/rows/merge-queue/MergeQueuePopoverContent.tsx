import React from 'react'
import { ChevronRight, CircleCheck, CircleX, ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useMergeQueueStore } from '@/store/merge-queue/merge-queue-store'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedMergeQueueDeparture,
  HostedMergeQueueEntry,
  HostedMergeQueueEntryState,
  HostedMergeQueueSnapshot
} from '#shared/source-control/merge-queue/hosted-merge-queue-types'
import { formatMergeQueueEta } from './merge-queue-summary'
import { MergeQueueEntryJobs } from './MergeQueueEntryJobs'

function stateLabel(state: HostedMergeQueueEntryState, t: Translate): string {
  switch (state) {
    case 'running':
      return t('mergeQueue.state.running', 'Running checks')
    case 'mergeable':
      return t('mergeQueue.state.mergeable', 'Ready to merge')
    case 'unmergeable':
      return t('mergeQueue.state.unmergeable', 'Cannot merge')
    case 'locked':
      return t('mergeQueue.state.locked', 'Locked')
    case 'waiting':
      return t('mergeQueue.state.waiting', 'Waiting')
  }
}

function EntryRow({
  repo,
  entry,
  pollKey
}: {
  repo: Repo
  entry: HostedMergeQueueEntry
  pollKey: number
}): React.JSX.Element {
  const t = useTranslate()
  const eta = formatMergeQueueEta(entry.etaSeconds, t)
  return (
    <Collapsible>
      <CollapsibleTrigger asChild disabled={!entry.testCommitSha}>
        <button
          type="button"
          className={cn(
            'group flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-2 py-1 text-left text-xs hover:bg-accent/50 disabled:cursor-default',
            !entry.mine && 'text-muted-foreground'
          )}
        >
          <ChevronRight className="size-3 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
          <span className="shrink-0 tabular-nums">#{entry.position}</span>
          <span className="min-w-0 flex-1 truncate" title={entry.title}>
            <span className="text-muted-foreground">#{entry.prNumber}</span> {entry.title}
          </span>
          {entry.author && (
            <span className="max-w-24 shrink-0 truncate text-muted-foreground" title={entry.author}>
              {entry.author}
            </span>
          )}
          <span
            className={cn(
              'shrink-0',
              entry.state === 'unmergeable' ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {stateLabel(entry.state, t)}
          </span>
          {eta && <span className="shrink-0 text-muted-foreground tabular-nums">{eta}</span>}
        </button>
      </CollapsibleTrigger>
      {entry.testCommitSha && (
        <CollapsibleContent>
          <div className="ms-4 border-s border-border/60">
            <MergeQueueEntryJobs
              key={entry.testCommitSha}
              repo={repo}
              sha={entry.testCommitSha}
              pollKey={pollKey}
            />
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

function DepartureRow({
  repo,
  departure
}: {
  repo: Repo
  departure: HostedMergeQueueDeparture
}): React.JSX.Element {
  const t = useTranslate()
  const removed = departure.kind === 'removed'
  const dismiss = (): void => {
    void window.api.mergeQueue
      ?.dismiss({ repoPath: repo.path, repoId: repo.id, prNumbers: [departure.prNumber] })
      .then(() => {
        const store = useMergeQueueStore.getState()
        const current = store.byRepo[repo.id]
        if (current?.status === 'ok') {
          store.setResult(repo.id, {
            status: 'ok',
            snapshot: {
              ...current.snapshot,
              departures: current.snapshot.departures.filter(
                (item) => item.prNumber !== departure.prNumber
              )
            }
          })
        }
      })
  }
  return (
    <div className="flex min-w-0 items-center gap-1.5 px-2 py-1 text-xs">
      {removed ? (
        <CircleX className="size-3 shrink-0 text-destructive" />
      ) : (
        <CircleCheck className="size-3 shrink-0 text-status-success" />
      )}
      <button
        type="button"
        onClick={() => openAppHttpLink(departure.url)}
        className="min-w-0 flex-1 cursor-pointer truncate text-left hover:underline"
        title={departure.title}
      >
        <span className="text-muted-foreground">#{departure.prNumber}</span> {departure.title}
      </button>
      <span
        title={departure.reason ?? undefined}
        className={cn(
          'max-w-40 shrink-0 truncate',
          removed ? 'text-destructive' : 'text-muted-foreground'
        )}
      >
        {removed
          ? departure.reason || t('mergeQueue.removed', 'Removed from queue')
          : t('mergeQueue.merged', 'Merged')}
      </span>
      {removed && (
        <Button type="button" size="xs" variant="ghost" onClick={dismiss}>
          {t('mergeQueue.dismiss', 'Dismiss')}
        </Button>
      )}
    </div>
  )
}

export function MergeQueuePopoverContent({
  repo,
  snapshot
}: {
  repo: Repo
  snapshot: HostedMergeQueueSnapshot
}): React.JSX.Element {
  const t = useTranslate()
  const mine = snapshot.entries.filter((entry) => entry.mine)
  const others = snapshot.entries.filter((entry) => !entry.mine)
  const removed = snapshot.departures.filter((departure) => departure.kind === 'removed')
  const merged = snapshot.departures.filter((departure) => departure.kind === 'merged')
  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex h-9 items-center gap-2 border-b border-border/60 ps-3 pe-2">
        <span className="min-w-0 flex-1 truncate text-[13px]">
          {t('mergeQueue.title', '{{repo}} merge queue ({{count}})', {
            repo: repo.displayName,
            count: snapshot.totalCount
          })}
        </span>
        {snapshot.stale && (
          <span className="shrink-0 text-2xs text-muted-foreground">
            {t('mergeQueue.stale', 'Out of date')}
          </span>
        )}
        {snapshot.queueUrl && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => openAppHttpLink(snapshot.queueUrl!)}
          >
            <ExternalLink className="size-3" />
            {t('mergeQueue.openOnGitHub', 'Open on GitHub')}
          </Button>
        )}
      </div>
      <div className="flex max-h-[min(60vh,28rem)] flex-col overflow-y-auto py-1 scrollbar-sleek">
        {mine.map((entry) => (
          <EntryRow key={entry.prNumber} repo={repo} entry={entry} pollKey={snapshot.readAt} />
        ))}
        {[...removed, ...merged].map((departure) => (
          <DepartureRow key={`d-${departure.prNumber}`} repo={repo} departure={departure} />
        ))}
        {others.length > 0 && (
          <>
            {(mine.length > 0 || snapshot.departures.length > 0) && (
              <div className="mx-2 my-1 border-t border-border/60" />
            )}
            {others.map((entry) => (
              <EntryRow key={entry.prNumber} repo={repo} entry={entry} pollKey={snapshot.readAt} />
            ))}
          </>
        )}
        {snapshot.entries.length === 0 && snapshot.departures.length === 0 && (
          <div className="px-3 py-2 text-xs text-muted-foreground">
            {t('mergeQueue.empty', 'The queue is empty.')}
          </div>
        )}
      </div>
    </div>
  )
}
