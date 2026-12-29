import React, { useEffect } from 'react'
import { CircleAlert, GitMerge } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useMergeQueueStore } from '@/store/merge-queue/merge-queue-store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Repo } from '#shared/repository/repo-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { formatMergeQueueEta, summarizeMergeQueue } from './merge-queue-summary'
import { MergeQueuePopoverContent } from './MergeQueuePopoverContent'
import {
  pickMergeQueueRepo,
  refreshMergeQueue,
  useMergeQueuePolling
} from './use-merge-queue-polling'

const stopHeaderGesture = (event: React.SyntheticEvent): void => event.stopPropagation()
// Why: portaled events still bubble to the header, whose Enter/Space toggle would swallow the press.
const stopHeaderActivationKey = (event: React.KeyboardEvent): void => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation()
  }
}

type MergeQueueChipProps = {
  repo: Repo
  hostRepos?: ReadonlyMap<ExecutionHostId, Repo>
}

/** Merge queue status for a repo header; renders nothing for repos without a queue. */
export function MergeQueueChip(props: MergeQueueChipProps): React.JSX.Element | null {
  // Why: off unmounts the polled chip, so no GitHub reads run.
  const enabled = useAppStoreKey('settings', (settings) => settings?.showGitHubMergeQueue !== false)
  return enabled ? <MergeQueueChipBody {...props} /> : null
}

function MergeQueueChipBody({
  repo: headerRepo,
  hostRepos
}: MergeQueueChipProps): React.JSX.Element | null {
  const repo = pickMergeQueueRepo(headerRepo, hostRepos)
  useMergeQueuePolling(repo)
  const t = useTranslate()
  const result = useMergeQueueStore((state) => state.byRepo[repo.id])
  const open = useMergeQueueStore((state) => state.openRepoId === repo.id)
  const summary = summarizeMergeQueue(result)
  const hidden = summary.tone === 'hidden' || result?.status !== 'ok'

  // Why: Radix never reports a close when the chip hides or unmounts, which would pin the fast poll.
  useEffect(() => {
    if (hidden && open) {
      useMergeQueueStore.getState().setOpen(null)
    }
  }, [hidden, open])
  useEffect(
    () => () => {
      if (useMergeQueueStore.getState().openRepoId === repo.id) {
        useMergeQueueStore.getState().setOpen(null)
      }
    },
    [repo.id]
  )

  if (hidden || result?.status !== 'ok') {
    return null
  }
  const snapshot = result.snapshot

  const onOpenChange = (next: boolean): void => {
    const store = useMergeQueueStore.getState()
    if (next) {
      store.setOpen(repo.id)
      void refreshMergeQueue(repo)
      return
    }
    store.setOpen(null)
    const merged = snapshot.departures
      .filter((departure) => departure.kind === 'merged')
      .map((departure) => departure.prNumber)
    if (merged.length > 0) {
      void window.api.mergeQueue
        ?.dismiss({ repoPath: repo.path, repoId: repo.id, prNumbers: merged })
        .then(() => useMergeQueueStore.getState().dropDepartures(repo.id, merged))
        .catch(() => {})
    }
  }

  const eta = formatMergeQueueEta(summary.leadEtaSeconds, t)
  const label =
    summary.mineCount > 0
      ? [
          String(summary.mineCount),
          summary.leadPosition !== null ? `#${summary.leadPosition}` : null,
          eta
        ]
          .filter(Boolean)
          .join(' · ')
      : summary.total > 0
        ? String(summary.total)
        : null
  const description =
    summary.tone === 'alert'
      ? t('mergeQueue.chipAlert', 'One of your PRs was removed from the merge queue')
      : t('mergeQueue.chipLabel', 'Merge queue: {{count}} queued', { count: summary.total })
  const Icon = summary.tone === 'alert' ? CircleAlert : GitMerge

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-merge-queue-chip=""
          aria-label={description}
          title={description}
          onClick={stopHeaderGesture}
          onPointerDown={stopHeaderGesture}
          onKeyDown={stopHeaderGesture}
          className={cn(
            'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm px-1 text-2xs leading-4 tabular-nums outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring',
            summary.tone === 'alert' && 'text-destructive',
            summary.tone === 'mine' && 'text-foreground',
            summary.tone === 'muted' && 'text-muted-foreground',
            summary.stale && 'opacity-60'
          )}
        >
          <Icon className="size-3" aria-hidden="true" />
          {label && <span>{label}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent
        tone="panel"
        side="bottom"
        align="start"
        sideOffset={6}
        aria-label={t('mergeQueue.popoverLabel', 'Merge queue')}
        className="w-[26rem] max-w-[calc(100vw-1rem)]"
        onClick={stopHeaderGesture}
        onPointerDown={stopHeaderGesture}
        onKeyDown={stopHeaderActivationKey}
      >
        <MergeQueuePopoverContent repo={repo} snapshot={snapshot} />
      </PopoverContent>
    </Popover>
  )
}
