// Delete everything the archive holds from one source, loaded or not. A source is a workspace; the row turns into the confirm.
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
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { OwnerMessageArchiveSource } from '#shared/owner-messages/owner-message'
import type { OwnerMessageHost } from '@/lib/owner-messages/owner-message-hosts'
import { useOwnerMessageSourceLabel } from './owner-message-source-label'

const sourceKey = (source: OwnerMessageArchiveSource): string => source.worktreeId ?? ''

function SourceRow({
  source,
  host,
  confirming,
  onAsk,
  onDelete,
  onCancel
}: {
  source: OwnerMessageArchiveSource
  host: OwnerMessageHost
  confirming: boolean
  onAsk: () => void
  onDelete: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { name, detail, path } = useOwnerMessageSourceLabel(source.worktreeId, host.hostId)
  if (confirming) {
    return (
      <div className="flex items-center gap-1.5 rounded-md bg-destructive/15 py-1 pr-1 pl-2 text-[13px] text-destructive">
        <span className="min-w-0 flex-1 break-words">
          {t('activityInbox.archiveDeleteSourceConfirm', 'Delete {{total}} from {{source}}?', {
            total: source.count,
            source: detail ? `${name} (${detail})` : name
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
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{name}</span>
        {detail ? (
          <span className="truncate text-2xs text-muted-foreground" title={path ?? detail}>
            {detail}
          </span>
        ) : null}
      </span>
      <span className="text-2xs tabular-nums text-muted-foreground">{source.count}</span>
      <Trash2 className="size-3.5" />
    </DropdownMenuItem>
  )
}

export function ActivityInboxArchiveSourceDelete({
  host,
  disabled,
  onDelete
}: {
  /** The computer whose archive this deletes from. */
  host: OwnerMessageHost
  disabled: boolean
  onDelete: (source: OwnerMessageArchiveSource) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Read as the menu opens, across the whole archive; null while that read is on its way.
  const [sources, setSources] = useState<readonly OwnerMessageArchiveSource[] | null>(null)
  const [failed, setFailed] = useState(false)
  // Counted as the confirm opened: messages archived meanwhile are not deleted unseen.
  const [confirm, setConfirm] = useState<OwnerMessageArchiveSource | null>(null)
  const onOpenChange = (open: boolean): void => {
    setConfirm(null)
    setSources(null)
    setFailed(false)
    if (!open) {
      return
    }
    void callRuntimeRpc<{ sources: OwnerMessageArchiveSource[] }>(
      host.target,
      'ownerMessages.owner.archiveSources',
      undefined,
      { background: true }
    ).then(
      (answer) => setSources(answer.sources),
      (error: unknown) => {
        console.warn('Failed to read the archive sources:', error)
        setFailed(true)
      }
    )
  }
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost-muted" size="xs" disabled={disabled}>
          <Trash2 />
          {t('activityInbox.archiveDeleteBySource', 'Delete by source')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel>
          {t(
            'activityInbox.archiveDeleteExplained',
            'Deletes archived messages only. Agent chats are not affected.'
          )}
        </DropdownMenuLabel>
        {failed ? (
          <p className="px-2 py-1.5 text-xs text-destructive">
            {t('activityInbox.archiveReadFailed', "Couldn't read the archive.")}
          </p>
        ) : null}
        {sources?.map((source) => (
          <SourceRow
            key={sourceKey(source)}
            host={host}
            source={confirm && sourceKey(confirm) === sourceKey(source) ? confirm : source}
            confirming={confirm !== null && sourceKey(confirm) === sourceKey(source)}
            onAsk={() => setConfirm(source)}
            onDelete={() => {
              if (confirm) {
                onDelete(confirm)
              }
              setConfirm(null)
              setSources(
                (held) => held?.filter((kept) => sourceKey(kept) !== sourceKey(source)) ?? null
              )
            }}
            onCancel={() => setConfirm(null)}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
