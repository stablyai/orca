import type React from 'react'
import { AlertTriangle, ChevronDown, Laptop, Server, ServerOff, Users } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotHostHeaderRow } from '#shared/bots/sidebar/bot-sidebar-host-grouping'
import {
  useFolderAttention,
  type BotAskPanes,
  type FolderReview
} from '../../folders/bot-folder-attention'
import { BotFolderNeedsYou } from '../../needs-you/BotFolderNeedsYou'
import type { ReviewScope } from '../../sharing/use-review-folder'
import type { BotSidebarSelectionEntry } from '../ordering/use-bot-sidebar-selection'

function CollapsedHostNeedsYou({
  name,
  members,
  permissions,
  onReview
}: {
  name: string
  members: readonly BotSidebarSelectionEntry[]
  permissions: BotAskPanes
  onReview: (review: FolderReview, scope?: ReviewScope) => void
}): React.JSX.Element | null {
  const { count, waiting } = useFolderAttention(members, permissions, true)
  if (!count) {
    return null
  }
  return <BotFolderNeedsYou name={name} count={count} onPress={() => onReview(waiting(), 'host')} />
}

function HostGlyph({
  row
}: {
  row: Pick<BotHostHeaderRow<BotSidebarSelectionEntry>, 'isLocal' | 'isShared' | 'host'>
}): React.JSX.Element {
  if (row.isLocal) {
    return <Laptop className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
  }
  if (row.isShared) {
    return <Users className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
  }
  const health = row.host?.health
  if (health === 'connecting') {
    return (
      <span className="inline-flex shrink-0 text-muted-foreground" aria-hidden="true">
        <LoadingSpinner className="size-3" />
      </span>
    )
  }
  if (health === 'blocked' || health === 'error') {
    return <AlertTriangle className="size-3 shrink-0 text-destructive" aria-hidden="true" />
  }
  if (health === 'disconnected') {
    return <ServerOff className="size-3 shrink-0 text-muted-foreground/80" aria-hidden="true" />
  }
  return <Server className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
}

/** Collapsible server/device heading inside the Bots sidebar when viewing All hosts. */
export function BotHostSectionHeader({
  row,
  permissions,
  onReview,
  onToggle
}: {
  row: BotHostHeaderRow<BotSidebarSelectionEntry>
  permissions: BotAskPanes
  onReview: (review: FolderReview, scope?: ReviewScope) => void
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const health = row.host?.health
  const statusText =
    health === 'disconnected'
      ? t('bots.row.disconnected', 'Disconnected')
      : health === 'connecting'
        ? t('bots.row.connecting', 'Connecting…')
        : null
  const title = row.host?.detail ? `${row.label} · ${row.host.detail}` : row.label
  const hasUnread = row.collapsed && row.members.some((member) => member.home.isUnread)

  return (
    <div
      data-bot-host-header={row.sectionId}
      className="flex h-7 shrink-0 items-center gap-1.5 px-1.5 pt-1 text-xs"
    >
      <button
        type="button"
        aria-expanded={!row.collapsed}
        title={title}
        className="group/bot-host flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left transition-colors hover:bg-worktree-sidebar-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-worktree-sidebar-ring focus-visible:ring-inset"
        onClick={onToggle}
      >
        <ChevronDown
          className={cn(
            'size-3 shrink-0 text-muted-foreground/80 transition-transform motion-reduce:transition-none',
            row.collapsed && '-rotate-90'
          )}
          aria-hidden="true"
        />
        <HostGlyph row={row} />
        <span
          className={cn(
            'min-w-0 truncate text-xs font-medium',
            hasUnread
              ? 'text-foreground'
              : 'text-muted-foreground group-hover/bot-host:text-foreground'
          )}
        >
          {row.label}
        </span>
        {statusText ? (
          <span className="shrink-0 text-3xs text-muted-foreground/75">{statusText}</span>
        ) : null}
        {hasUnread ? (
          <span className="size-1.5 shrink-0 rounded-full bg-foreground/70" aria-hidden="true" />
        ) : null}
        {hasUnread ? <span className="sr-only">{t('bots.chats.unread', 'Unread')}</span> : null}
        <span className="ml-auto shrink-0 text-2xs tabular-nums text-muted-foreground/75">
          {row.members.length}
        </span>
      </button>
      {row.collapsed ? (
        <CollapsedHostNeedsYou
          name={row.label}
          members={row.members}
          permissions={permissions}
          onReview={onReview}
        />
      ) : null}
    </div>
  )
}
