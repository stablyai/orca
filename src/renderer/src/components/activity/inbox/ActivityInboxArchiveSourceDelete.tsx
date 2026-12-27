// Delete everything the archive holds from one source. A source is a workspace; the row turns into the confirm.
import React, { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import type { ArchivedOwnerMessage } from '#shared/owner-messages/owner-message'

type Source = { key: string; worktreeId: string | null; ids: readonly string[] }

function sourcesOf(messages: readonly ArchivedOwnerMessage[]): Source[] {
  const byWorkspace = new Map<string | null, string[]>()
  for (const { worktreeId, id } of messages) {
    const ids = byWorkspace.get(worktreeId)
    if (ids) {
      ids.push(id)
    } else {
      byWorkspace.set(worktreeId, [id])
    }
  }
  return [...byWorkspace].map(([worktreeId, ids]) => ({ key: worktreeId ?? '', worktreeId, ids }))
}

function SourceRow({
  source,
  confirming,
  onAsk,
  onDelete,
  onCancel
}: {
  source: Source
  confirming: boolean
  onAsk: () => void
  onDelete: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const workspace = useWorktreeById(source.worktreeId)
  const name = workspace?.displayName ?? t('activityInbox.messageFromAgent', 'Agent')
  const count = source.ids.length
  if (confirming) {
    return (
      <div className="flex items-center gap-1.5 rounded-md bg-destructive/15 py-1 pr-1 pl-2 text-[13px] text-destructive">
        <span className="min-w-0 flex-1 break-words">
          {t('activityInbox.archiveDeleteSourceConfirm', 'Delete {{total}} from {{source}}?', {
            total: count,
            source: name
          })}
        </span>
        <Button variant="destructive" size="xs" autoFocus onClick={onDelete}>
          {t('activityInbox.archiveDeleteYes', 'Delete')}
        </Button>
        <Button variant="ghost" size="xs" onClick={onCancel}>
          {t('activityInbox.archiveDeleteNo', 'Cancel')}
        </Button>
      </div>
    )
  }
  return (
    <DropdownMenuItem
      onSelect={(event) => {
        event.preventDefault()
        onAsk()
      }}
    >
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="text-2xs tabular-nums text-muted-foreground">{count}</span>
      <Trash2 className="size-3.5" />
    </DropdownMenuItem>
  )
}

export function ActivityInboxArchiveSourceDelete({
  messages,
  onDelete
}: {
  messages: readonly ArchivedOwnerMessage[]
  onDelete: (ids: readonly string[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Ids as the confirm opened: messages arriving meanwhile are not deleted unseen.
  const [confirm, setConfirm] = useState<Source | null>(null)
  return (
    <DropdownMenu onOpenChange={() => setConfirm(null)}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost-muted" size="xs" disabled={messages.length === 0}>
          <Trash2 />
          {t('activityInbox.archiveDeleteBySource', 'Delete by source')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel>
          {t(
            'activityInbox.archiveDeleteExplained',
            'Deletes archived messages only. Agent chats are not affected.'
          )}
        </DropdownMenuLabel>
        {sourcesOf(messages).map((source) => (
          <SourceRow
            key={source.key}
            source={confirm?.key === source.key ? confirm : source}
            confirming={confirm?.key === source.key}
            onAsk={() => setConfirm(source)}
            onDelete={() => {
              onDelete(confirm?.ids ?? [])
              setConfirm(null)
            }}
            onCancel={() => setConfirm(null)}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
