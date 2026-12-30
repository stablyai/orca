import { createContext, useContext, useRef, useSyncExternalStore } from 'react'
import {
  createMembershipStore,
  type MembershipStore
} from '../../../../../shared/collections/membership-store'
import { Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  QueuedMessageRowTool,
  QueuedMessagesBlockedReason
} from './NativeChatQueuedMessageRowTools'
import { NativeChatPendingIcon } from './NativeChatPendingIcon'
import {
  QueuedMessageSendNowIcon,
  queuedMessageCardSendNow
} from './NativeChatQueuedMessageSendNow'
import { refocusAfterQueueAction } from './native-chat-queue-refocus'
import type { StructuredAgentSessionQueuedMessagesController } from './use-structured-agent-session-queued-messages'
import { useUsageLimitHoldsQueue } from './use-usage-limit-holds-queue'

/** Other agents' waiting mail and what a person can do with it before the agent takes it. */
export type NativeChatWaitingAgentMail = Pick<
  StructuredAgentSessionQueuedMessagesController,
  'steer' | 'remove' | 'pending' | 'isWorking' | 'steerInterrupts' | 'edit'
> & {
  /** Stopping, or the host can't take a send now: Steer is greyed, as on the queue's cards. */
  steerHeld: boolean
  /** Which rows offer Edit, which opens one in the queue's editor above the composer. */
  editable: MembershipStore
  /** Idle mail that can follow a staged agent switch past the current agent's limit. */
  switchable?: MembershipStore
  focusComposer?: () => void
}

export const NativeChatWaitingAgentMailContext = createContext<NativeChatWaitingAgentMail | null>(
  null
)

/** The waiting mail itself, apart from its actions, so a new arrival redraws no other row's buttons. */
export const NativeChatWaitingAgentMailRowsContext = createContext<
  readonly NativeChatMessage[] | null
>(null)

const NO_ROWS: MembershipStore = createMembershipStore(() => false)

function useMailMembership(store: MembershipStore = NO_ROWS, id: string): boolean {
  const read = (): boolean => store.has(id)
  return useSyncExternalStore(store.subscribe, read, read)
}

/** Steer (Send while idle), Edit and Delete on a waiting agent message, as its queued card offered. */
export function NativeChatWaitingAgentMailActions({
  queuedMessageId
}: {
  queuedMessageId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const actions = useContext(NativeChatWaitingAgentMailContext)
  const ref = useRef<HTMLSpanElement>(null)
  const limitHeld = useUsageLimitHoldsQueue()
  const blockedReason = useContext(QueuedMessagesBlockedReason)
  const followsSwitch = useMailMembership(actions?.switchable, queuedMessageId)
  const editable = useMailMembership(actions?.editable, queuedMessageId)
  if (!actions) {
    return null
  }
  // Sending or deleting removes this row and the focused button with it.
  const refocusAfter = (action: Promise<unknown>): void =>
    refocusAfterQueueAction(action, ref.current, actions.focusComposer)
  const pending = actions.pending(queuedMessageId)
  const busy = pending !== null
  const sendNow = queuedMessageCardSendNow(
    { hold: 'turn' },
    actions.isWorking,
    actions.steerInterrupts === true,
    t
  )
  const editLabel = t('components.native-chat.queuedMessages.editMessage', 'Edit message')
  const deleteLabel = t('components.native-chat.queuedMessages.delete', 'Delete')
  return (
    // As on a queued card's tool row: the buttons' own padding spaces their glyphs, each keeps a 24px floor
    // at any text size, and a 1px seam stops a neighbor's hit area reaching into one at a fractional x.
    <span ref={ref} className="flex items-center gap-px">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="min-h-[24px] min-w-[24px]"
            disabled={actions.steerHeld || (limitHeld && !followsSwitch) || busy}
            onClick={() => refocusAfter(actions.steer(queuedMessageId))}
          >
            <NativeChatPendingIcon pending={pending === 'send'} className="size-3">
              <QueuedMessageSendNowIcon action={sendNow.action} className="size-3" />
            </NativeChatPendingIcon>
            {sendNow.label}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {sendNow.hint}
        </TooltipContent>
      </Tooltip>
      {editable ? (
        <QueuedMessageRowTool
          label={editLabel}
          disabled={busy}
          blockedReason={blockedReason}
          onClick={() => void actions.edit(queuedMessageId)}
        >
          <Pencil className="size-3.5" />
        </QueuedMessageRowTool>
      ) : null}
      <QueuedMessageRowTool
        label={deleteLabel}
        disabled={busy}
        blockedReason={blockedReason}
        onClick={() => refocusAfter(actions.remove(queuedMessageId))}
      >
        <NativeChatPendingIcon pending={pending === 'delete'} className="size-3.5">
          <Trash2 className="size-3.5" />
        </NativeChatPendingIcon>
      </QueuedMessageRowTool>
    </span>
  )
}
