import { useId, type Ref } from 'react'
import { AlertCircle, ChevronDown, ChevronUp, Play, Send, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { QueuedMessageHeaderCaption } from './native-chat-queued-card-caption'
import { QUEUED_PAUSED_HEADER_REASON } from './native-chat-queued-paused-card'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { QueuedMessagesPendingAction } from './use-structured-agent-session-queued-messages'
import { NativeChatPendingIcon } from './NativeChatPendingIcon'
import {
  queueBatchBlockText,
  type AgentSessionQueueBatchBlock
} from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'

export function NativeChatQueueHeader({
  foldRef,
  count,
  attentionCaption,
  pause,
  queuePending,
  clearCapable,
  expanded,
  listId,
  onToggle,
  onClearAll,
  onResume,
  sendAll
}: {
  foldRef: Ref<HTMLButtonElement>
  count: number
  attentionCaption: QueuedMessageHeaderCaption | null
  pause: { reason: string } | null
  queuePending: QueuedMessagesPendingAction | null
  clearCapable: boolean
  expanded: boolean
  listId: string
  onToggle: () => void
  onClearAll: () => void
  onResume: () => void
  sendAll?: { block: AgentSessionQueueBatchBlock | undefined; onPress: () => void }
}): React.JSX.Element {
  const t = useTranslate()
  const reasonId = useId()
  const hasBatchAndPause = Boolean(sendAll && pause)
  const batchPending = queuePending === 'sendAll'
  const batchReason =
    sendAll?.block && !batchPending ? queueBatchBlockText(sendAll.block, t) : undefined
  const state = pause
    ? t('components.native-chat.queuedMessages.paused', 'Paused')
    : t('components.native-chat.queuedMessages.queued', 'Queued')
  // Rows already show how many are queued; only a collapsed list needs the count.
  const hiddenCount = t('components.native-chat.queuedMessages.queuedCount', '{{count}} queued', {
    count,
    defaultValue_one: '{{count}} queued'
  })
  const narrowKeepsState = Boolean(pause && !expanded && attentionCaption)
  return (
    <div
      data-native-chat-dock-pinned
      className={cn('flex items-center gap-1 px-1.5', sendAll ? 'min-h-8 flex-wrap' : 'h-8')}
    >
      {count === 0 ? (
        // Only agent mail is waiting, drawn in the transcript: nothing to fold here.
        <span className="flex h-6 min-w-0 flex-1 items-center px-1.5 font-medium text-foreground">
          <span className="truncate">{state}</span>
        </span>
      ) : (
        <button
          ref={foldRef}
          type="button"
          className={cn(
            'group/queue-header flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring',
            hasBatchAndPause && 'max-w-full min-w-36 @max-xs:basis-full'
          )}
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={onToggle}
        >
          {/* A narrow dock keeps the paused state and its alert whole; the count and caption stay for
              screen readers, and the alert's tooltip shows the caption. */}
          <span
            className={cn(
              'min-w-0 truncate',
              // A paused card's reason gives way before the state does.
              attentionCaption?.action ? 'shrink-0' : narrowKeepsState && '@max-[360px]:shrink-0'
            )}
          >
            {pause && !expanded ? (
              <span>
                {state}
                <span className={cn(narrowKeepsState && '@max-[360px]:sr-only')}> · </span>
              </span>
            ) : null}
            <span
              className={cn(
                'font-medium text-foreground group-hover/queue-header:text-accent-foreground',
                narrowKeepsState && '@max-[360px]:sr-only'
              )}
            >
              {expanded ? state : hiddenCount}
            </span>
          </span>
          {expanded ? (
            <ChevronUp className="size-3 shrink-0" aria-hidden />
          ) : (
            <ChevronDown className="size-3 shrink-0" aria-hidden />
          )}
          {attentionCaption ? (
            <span className="flex min-w-0 items-center gap-1 text-destructive">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="flex shrink-0">
                    <AlertCircle className="size-3.5" aria-hidden />
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4} wrap="normal" className="max-w-72">
                  {attentionCaption.text}
                </TooltipContent>
              </Tooltip>
              {attentionCaption.action ? (
                // The reason gives way first, so the way out always shows.
                <span className="flex min-w-0 gap-1 @max-[360px]:sr-only">
                  {attentionCaption.reason ? (
                    <span className={cn('truncate', QUEUED_PAUSED_HEADER_REASON)}>
                      {attentionCaption.reason}
                    </span>
                  ) : null}
                  <span className="shrink-0 whitespace-nowrap">{attentionCaption.action}</span>
                </span>
              ) : (
                <span className="truncate @max-[360px]:sr-only">{attentionCaption.text}</span>
              )}
            </span>
          ) : null}
        </button>
      )}
      {sendAll ? (
        <Button
          type="button"
          variant="chat-tool"
          size="xs"
          className={cn('shrink-0', hasBatchAndPause && 'ml-auto')}
          disabled={Boolean(batchReason) || queuePending !== null}
          aria-describedby={batchReason ? reasonId : undefined}
          onClick={sendAll.onPress}
        >
          <NativeChatPendingIcon pending={batchPending} className="size-3">
            <Send className="size-3" />
          </NativeChatPendingIcon>
          {t('components.native-chat.queuedMessages.sendAll', 'Send all')}
        </Button>
      ) : null}
      {pause ? (
        <>
          {/* Each greys during the other: a Resume would send the cards a Clear is deleting. */}
          <Button
            type="button"
            variant="chat-tool"
            size="xs"
            disabled={!clearCapable || queuePending !== null}
            onClick={onClearAll}
          >
            <NativeChatPendingIcon pending={queuePending === 'clear'} className="size-3">
              <Trash2 className="size-3" />
            </NativeChatPendingIcon>
            {t('components.native-chat.queuedMessages.clearAll', 'Clear all')}
          </Button>
          <Button
            type="button"
            variant="default"
            size="xs"
            disabled={queuePending !== null}
            onClick={onResume}
          >
            <NativeChatPendingIcon pending={queuePending === 'resume'} className="size-3">
              <Play className="size-3" />
            </NativeChatPendingIcon>
            {t('components.native-chat.queuedMessages.resume', 'Resume')}
          </Button>
        </>
      ) : null}
      {batchReason ? (
        <div id={reasonId} className="basis-full px-1.5 pb-1.5 text-xs text-muted-foreground">
          {batchReason}
        </div>
      ) : null}
    </div>
  )
}
