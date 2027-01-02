import { useId, useRef, type Ref } from 'react'
import { AlertCircle, ChevronDown, ChevronUp, Play, Send, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { QueuedMessagesPendingAction } from './use-structured-agent-session-queued-messages'
import { NativeChatPendingIcon } from './NativeChatPendingIcon'
import {
  queueBatchBlockText,
  type AgentSessionQueueBatchBlock
} from '#shared/agent-session/requests/agent-session-queued-message-wire'

export function NativeChatQueueHeader({
  foldRef,
  count,
  attentionCaption,
  pause,
  limit,
  limitHeld,
  queuePending,
  clearable,
  clearCapable,
  expanded,
  listId,
  onToggle,
  onClearAll,
  resumeHeld,
  onResume,
  sendAll
}: {
  foldRef: Ref<HTMLButtonElement>
  count: number
  attentionCaption: string | null
  pause: { reason: string } | null
  /** The chat's usage-limit card is showing: what the queue waits for, in place of a pause. */
  limit: 'autoResumes' | 'waits' | 'ready' | null
  /** Its reset is still ahead, so Resume would be refused. */
  limitHeld: boolean
  queuePending: QueuedMessagesPendingAction | null
  /** Held here, with something Clear all takes. */
  clearable: boolean
  clearCapable: boolean
  expanded: boolean
  listId: string
  onToggle: () => void
  onClearAll: () => void
  /** The chat's bot is paused, so it takes no turn. */
  resumeHeld: boolean
  onResume: () => void
  sendAll?: { block: AgentSessionQueueBatchBlock | undefined; onPress: () => void }
}): React.JSX.Element {
  const t = useTranslate()
  const reasonId = useId()
  const resumeRef = useRef<HTMLButtonElement>(null)
  /** The pointer resting in Resume's area; outlives Resume until the pointer moves off. */
  const restRef = useRef<{ area: DOMRect; x: number; y: number } | null>(null)
  const trackPointer = ({ clientX: x, clientY: y }: React.PointerEvent): void => {
    const area = resumeRef.current?.getBoundingClientRect() ?? restRef.current?.area
    // Floored: some pointer events report whole pixels only.
    const inside =
      area !== undefined &&
      x >= Math.floor(area.left) &&
      x <= area.right &&
      y >= Math.floor(area.top) &&
      y <= area.bottom
    restRef.current = inside ? { area, x, y } : null
  }
  const hasBatchAndPause = Boolean(sendAll && pause)
  const batchPending = queuePending === 'sendAll'
  const batchReason =
    sendAll?.block && !batchPending ? queueBatchBlockText(sendAll.block, t) : undefined
  const queued = t('components.native-chat.queuedMessages.queued', 'Queued')
  const hiddenCount = t('components.native-chat.queuedMessages.queuedCount', '{{count}} queued', {
    count,
    defaultValue_one: '{{count}} queued'
  })
  const state = pause
    ? t('components.native-chat.queuedMessages.paused', 'Paused')
    : count > 1
      ? `${queued} • ${count}`
      : queued
  const detail =
    limit === 'autoResumes'
      ? t('components.native-chat.queuedMessages.autoResumes', 'auto-resumes')
      : limit === 'waits'
        ? t('components.native-chat.queuedMessages.waitsForLimit', 'waits for limit')
        : pause?.reason === 'stopped'
          ? t('components.native-chat.queuedMessages.pausedStopped', 'stopped')
          : pause?.reason === 'failed'
            ? t('components.native-chat.queuedMessages.pausedFailed', 'failed')
            : null
  const resumes = pause !== null && !limitHeld
  const clearLabel = t('components.native-chat.queuedMessages.clearAll', 'Clear all')
  return (
    <div data-native-chat-dock-pinned>
      <div
        className={cn(
          'flex select-none items-center gap-1 px-1.5',
          sendAll ? 'min-h-8 flex-wrap py-1' : 'h-8'
        )}
        onPointerOver={trackPointer}
        onPointerMove={trackPointer}
        onPointerLeave={() => {
          restRef.current = null
        }}
      >
        {count === 0 ? (
          // Only agent mail is waiting, drawn in the transcript: nothing to fold here.
          <span className="flex h-6 min-w-0 flex-1 items-center px-1.5">
            <span className="truncate">
              <span className="font-medium text-foreground">{state}</span>
              {detail ? ` · ${detail}` : null}
            </span>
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
            <span className="min-w-0 truncate">
              <span className="font-medium text-foreground group-hover/queue-header:text-accent-foreground">
                {state}
              </span>
              {detail ? ` · ${detail}` : null}
              {pause && !expanded ? (
                <>
                  <span className="@max-[22rem]:hidden">{` · ${hiddenCount}`}</span>
                  {/* Beside Resume in a narrow chat, only the number fits. */}
                  <span className="@min-[22rem]:hidden">{` · ${count}`}</span>
                </>
              ) : null}
            </span>
            {expanded ? (
              <ChevronUp className="size-3 shrink-0" aria-hidden />
            ) : (
              <ChevronDown className="size-3 shrink-0" aria-hidden />
            )}
            {attentionCaption ? (
              <span className="flex min-w-0 items-center gap-1 text-destructive">
                <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{attentionCaption}</span>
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
        {clearable ? (
          // Each greys during the other: a Resume would send the cards a Clear is deleting.
          <Button
            type="button"
            variant="chat-tool"
            size="xs"
            disabled={!clearCapable || queuePending !== null}
            title={clearLabel}
            onClick={(event) => {
              const rest = resumeRef.current ? null : restRef.current
              // It slid under that pointer. Keys send no detail; screen readers click the center.
              if (
                rest &&
                event.detail > 0 &&
                Math.abs(event.clientX - rest.x) <= 1 &&
                Math.abs(event.clientY - rest.y) <= 1
              ) {
                return
              }
              onClearAll()
            }}
          >
            <NativeChatPendingIcon pending={queuePending === 'clear'} className="size-3">
              <Trash2 className="size-3" />
            </NativeChatPendingIcon>
            {/* On one line with Resume in a narrow chat, only the icon, so the reason and count fit. */}
            <span className={cn(resumes && !sendAll && '@max-[22rem]:sr-only')}>{clearLabel}</span>
          </Button>
        ) : null}
        {resumes ? (
          <Button
            ref={resumeRef}
            type="button"
            variant="default"
            size="xs"
            disabled={resumeHeld || queuePending !== null}
            onClick={onResume}
          >
            <NativeChatPendingIcon pending={queuePending === 'resume'} className="size-3">
              <Play className="size-3" />
            </NativeChatPendingIcon>
            {t('components.native-chat.queuedMessages.resume', 'Resume')}
          </Button>
        ) : null}
      </div>
      {batchReason ? (
        <p id={reasonId} className={cn('px-3 text-xs text-muted-foreground', !expanded && 'pb-1')}>
          {batchReason}
        </p>
      ) : null}
    </div>
  )
}
