import type { MouseEvent } from 'react'
import { Link } from 'lucide-react'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  HOVER_CARD_LINE,
  HoverCardCopyIcon,
  HoverCardGlyph
} from './sidebar/workspace-card/hover/hover-card-line'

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
    <div className={HOVER_CARD_LINE}>
      <HoverCardGlyph>
        <Link className="size-3.5" />
      </HoverCardGlyph>
      <button
        type="button"
        className="min-w-0 flex-1 truncate text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
        title={url}
        onClick={handleOpen}
      >
        <span className="underline-offset-2 group-hover/line:underline">
          {url.replace(/^https?:\/\//, '').replace(/\/$/, '')}
        </span>
      </button>
      <span className="flex h-4 shrink-0 items-center">
        <HoverCardCopyIcon value={url} copied={status === 'copied'} onCopy={handleCopy} />
      </span>
    </div>
  )
}
