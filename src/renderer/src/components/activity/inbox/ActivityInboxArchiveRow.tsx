// One archived message: what it said, how it ended, and deleting it.
import React from 'react'
import { CircleHelp, StickyNote, Trash2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { BotItemClampedText } from '@/components/bots/items/comments/BotItemClampedText'
import type { ArchivedOwnerMessage } from '#shared/owner-messages/owner-message'
import { ActivityInboxRow } from './ActivityInboxRow'
import { ownBotHost } from '@/lib/bot-hosts'
import { openOwnerMessageAgent } from './open-owner-message-agent'
import { useOwnerMessageSourceLabel } from './owner-message-source-label'

/** How it ended; an answer is shown first. */
function useArchivedOutcome({ kind, closedBy, answerText }: ArchivedOwnerMessage): string {
  const t = useTranslate()
  if (answerText !== null) {
    return t('activityInbox.archiveAnswered', 'Answered: {{answer}}', { answer: answerText })
  }
  if (closedBy === 'agent') {
    return t('activityInbox.archiveTakenBack', 'Taken back by the agent')
  }
  return kind === 'question'
    ? t('activityInbox.archiveDismissed', 'Cleared without an answer')
    : t('activityInbox.archiveRead', 'Cleared')
}

export function ActivityInboxArchiveRow({
  message,
  isFirst,
  deleting,
  onDelete,
  wholeBody,
  onReadBody
}: {
  message: ArchivedOwnerMessage
  isFirst: boolean
  deleting: boolean
  onDelete: () => void
  /** Read on Show more when the listed body is only a preview. */
  wholeBody: string | undefined
  onReadBody: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const source = useOwnerMessageSourceLabel(message.worktreeId)
  const outcome = useArchivedOutcome(message)
  const question = message.kind === 'question'
  const Icon = question ? CircleHelp : StickyNote
  const kind = question
    ? t('activityInbox.messageQuestion', 'Question')
    : t('activityInbox.messageNote', 'Note')
  const deleteLabel = t('activityInbox.archiveDelete', 'Delete from the archive')
  return (
    <ActivityInboxRow
      rowKey={message.id}
      isFirst={isFirst}
      avatar={<Icon className="size-3.5 text-muted-foreground" aria-hidden />}
      title={source.name}
      timestamp={message.closedAt}
      line={message.title}
      lineInFull
      contextIcon={<Icon className="size-3" aria-hidden />}
      context={`${kind} · ${outcome}`}
      detail={
        message.body ? (
          <BotItemClampedText
            text={wholeBody ?? message.body}
            cut={message.bodyCut && wholeBody === undefined}
            onToggle={
              message.bodyCut && wholeBody === undefined ? () => onReadBody(message.id) : undefined
            }
            clampClassName="max-h-60"
            clampLines={12}
          />
        ) : undefined
      }
      actions={
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={deleteLabel}
              className="size-5"
              disabled={deleting}
              onClick={onDelete}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {deleteLabel}
          </TooltipContent>
        </Tooltip>
      }
      selected={false}
      onOpen={() => openOwnerMessageAgent(message, ownBotHost().hostId)}
    />
  )
}
