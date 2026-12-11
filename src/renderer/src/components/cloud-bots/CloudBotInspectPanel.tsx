// Read-only inspection of a task's committed files (DESIGN 4.4.5): verified Git objects at one
// commit, with no shell, relay or device grant behind it.
import React from 'react'
import { ArrowLeft, File, Folder } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { useTranslate } from '@/i18n/use-translate'
import type * as z from 'zod'
import type {
  InspectBlobResponse,
  InspectTreeResponse
} from '../../../../shared/cloud-bots/cloud-bots-inspect-wire'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { shortSha } from './cloud-bot-run-actions'
import type { CloudBotsQuery } from './use-cloud-bots-query'

type Tree = z.infer<typeof InspectTreeResponse>
type Blob = z.infer<typeof InspectBlobResponse>

function parentOf(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '' : path.slice(0, cut)
}

export function CloudBotInspectPanel({
  sha,
  path,
  tree,
  blob,
  onOpen,
  onBack
}: {
  sha: string
  /** The folder listed, or the file shown when `blob` is set. */
  path: string
  tree: CloudBotsQuery<Tree> | null
  blob: CloudBotsQuery<Blob> | null
  onOpen: (path: string, kind: 'tree' | 'blob') => void
  onBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const query = blob ?? tree
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" size="xs" className="-ml-2" onClick={onBack}>
          <ArrowLeft aria-hidden />
          {t('cloudBots.inspect.back', 'Run')}
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono text-xs">{path || '/'}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {t('cloudBots.inspect.readOnly', 'Read-only at {{sha}}', { sha: shortSha(sha) })}
        </span>
      </div>
      {path ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="self-start"
          aria-label={t('cloudBots.inspect.up', 'Parent folder')}
          onClick={() => onOpen(parentOf(path), 'tree')}
        >
          <span className="font-mono">..</span>
        </Button>
      ) : null}
      {!query || query.state === 'loading' ? (
        <div className="space-y-1.5">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/3" />
        </div>
      ) : query.state === 'error' ? (
        <InlineError
          title={t('cloudBots.inspect.failed', 'Couldn’t read these files.')}
          detail={cloudBotsFailureCopy(query.failure, t)}
          retryLabel={t('cloudBots.retry', 'Retry')}
          onRetry={query.reload}
        />
      ) : blob && blob.state === 'ready' ? (
        <BlobView blob={blob.value} />
      ) : tree && tree.state === 'ready' ? (
        <TreeView tree={tree.value} onOpen={onOpen} />
      ) : null}
    </div>
  )
}

function TreeView({
  tree,
  onOpen
}: {
  tree: Tree
  onOpen: (path: string, kind: 'tree' | 'blob') => void
}): React.JSX.Element {
  const t = useTranslate()
  const entries = [...tree.entries].sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'tree' ? -1 : 1
  )
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <ul className="max-h-[50vh] overflow-y-auto py-1 scrollbar-sleek">
        {entries.map((entry) => (
          <li key={entry.path}>
            <button
              type="button"
              disabled={entry.type !== 'tree' && entry.type !== 'blob'}
              onClick={() => onOpen(entry.path, entry.type === 'tree' ? 'tree' : 'blob')}
              className="flex w-full items-center gap-2 px-2.5 py-1 text-left text-xs outline-none hover:bg-accent/60 focus-visible:bg-accent/60 disabled:text-muted-foreground"
            >
              {entry.type === 'tree' ? (
                <Folder aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <File aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 truncate font-mono">{entry.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {tree.truncated ? (
        <p className="border-t border-border px-2.5 py-1 text-xs text-muted-foreground">
          {t('cloudBots.inspect.truncated', 'Showing the first part of this folder.')}
        </p>
      ) : null}
    </div>
  )
}

function BlobView({ blob }: { blob: Blob }): React.JSX.Element {
  const t = useTranslate()
  if (blob.encoding !== 'utf8') {
    return (
      <p className="text-xs text-muted-foreground">
        {t('cloudBots.inspect.binary', 'Binary file, {{size}} bytes.', { size: blob.size })}
      </p>
    )
  }
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <pre className="max-h-[50vh] overflow-auto px-3 py-2 font-mono text-2xs leading-4 scrollbar-sleek">
        {blob.content}
      </pre>
      {blob.truncated ? (
        <p className="border-t border-border px-2.5 py-1 text-xs text-muted-foreground">
          {t('cloudBots.inspect.blobTruncated', 'Showing the start of this file.')}
        </p>
      ) : null}
    </div>
  )
}
