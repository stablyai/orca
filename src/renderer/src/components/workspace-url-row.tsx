import type { MouseEvent } from 'react'
import { Check, Copy, Link } from 'lucide-react'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { MetadataActionIcon } from './sidebar/workspace-card/metadata/WorktreeCardMetadataControls'

/** The card's link icon: Minimal cards have no hover card, so the icon itself opens the link. */
export function WorkspaceUrlTrigger({
  worktreeId,
  url
}: {
  worktreeId: string
  url: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      className="inline-flex size-3.5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
      aria-label={t('auto.components.sidebar.WorktreeCardPorts.workspaceLink', 'Workspace link')}
      title={url}
      onClick={(event) => {
        event.stopPropagation()
        openAppHttpLink(url, { worktreeId, event })
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Link className="size-3" />
    </button>
  )
}

/** The workspace's saved link (`orca worktree set --url`): a click opens it, copy shows on hover. */
export function WorkspaceUrlRow({
  worktreeId,
  url
}: {
  worktreeId: string
  url: string
}): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status } = useClipboardTextCopyFeedback(url)
  const handleOpen = (event: MouseEvent): void => {
    event.stopPropagation()
    openAppHttpLink(url, { worktreeId, event })
  }
  const handleCopy = (event: MouseEvent): void => {
    event.stopPropagation()
    void copyText()
  }
  return (
    <div className="group/line relative -mx-1.5 flex min-w-0 gap-2 rounded-md px-1.5 py-1 text-left hover:bg-accent">
      <span className="flex h-4 w-3.5 shrink-0 items-center justify-center text-muted-foreground">
        <Link className="size-3" />
      </span>
      <button
        type="button"
        className="min-w-0 flex-1 truncate text-start outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
        title={url}
        onClick={handleOpen}
      >
        <span className="underline-offset-2 group-hover/line:underline">
          {url.replace(/^https?:\/\//, '').replace(/\/$/, '')}
        </span>
      </button>
      <span
        className={cn(
          'relative -my-1 flex h-6 shrink-0 items-center text-muted-foreground transition-opacity group-focus-within/line:opacity-100 group-hover/line:opacity-100 not-can-hover:opacity-100',
          status !== 'copied' && 'opacity-0'
        )}
      >
        <MetadataActionIcon
          label={t('auto.components.sidebar.WorktreeCardPorts.c8067a829a', 'Copy {{value0}}', {
            value0: url
          })}
          onClick={handleCopy}
        >
          {status === 'copied' ? <Check className="size-3" /> : <Copy className="size-3" />}
        </MetadataActionIcon>
        <span role="status" className="sr-only">
          {status === 'copied' &&
            t('auto.components.sidebar.WorktreeCardPorts.c89f290e25', 'Copied {{value0}}', {
              value0: url
            })}
        </span>
      </span>
    </div>
  )
}
