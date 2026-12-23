import '../../db/contract-constants'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../db/messages/mailbox-routing-page'
import {
  selectUndeliveredMailOwnership,
  selectUndeliveredUnreadMessageIds,
  type MailOwnershipRow
} from '../../db/messages/undelivered-inbox-query'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import type { MessageRow, MessageType } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'

export type OrchestrationMessageWaiter = { typeFilter: string[] | undefined }

export function messageTypeHasOrchestrationWaiter(
  waiters: ReadonlySet<OrchestrationMessageWaiter> | undefined,
  messageType: string
): boolean {
  for (const waiter of waiters ?? []) {
    if (!waiter.typeFilter || waiter.typeFilter.includes(messageType)) {
      return true
    }
  }
  return false
}

export function hasUnfilteredOrchestrationWaiter(
  waiters: ReadonlySet<OrchestrationMessageWaiter> | undefined
): boolean {
  for (const waiter of waiters ?? []) {
    if (!waiter.typeFilter) {
      return true
    }
  }
  return false
}

export type OrchestrationPointerBatch = {
  messages: MessageRow[]
  /** The consumer's unacked batch, named in the reminder. */
  heldDeliveryId: string | undefined
}

/** Both delivery lanes share this synchronous SQL selection; unfiltered waiters preempt all pointers.
 * Concrete waiter types are excluded byte-exactly in SQL; no JavaScript post-filter is needed.
 * An unacked batch defers rather than drops: only mail it does not hold is eligible, once each. */
type PointerSelection = {
  db: OrchestrationDb
  mailboxHandle: string
  waiters: ReadonlySet<OrchestrationMessageWaiter> | undefined
  reservedTypes: ReadonlySet<string> | undefined
  /** A terminal's own mailbox leaves rows a Run owns undelivered for routing to move. */
  excludeRunOwnedDirect?: boolean
  newestFirst?: boolean
  /** Only these types, by the typed inbox index. */
  types?: MessageType[]
}

function pointerExclusions(input: PointerSelection, excludeIds?: readonly string[]) {
  const excludedTypes = new Set(input.reservedTypes)
  for (const waiter of input.waiters ?? []) {
    for (const type of waiter.typeFilter ?? []) {
      excludedTypes.add(type)
    }
  }
  return {
    excludeTypes: [...excludedTypes],
    excludeIds,
    excludeRunOwnedDirect: input.excludeRunOwnedDirect
  }
}

export function selectOrchestrationPointerSequence(input: PointerSelection): number | undefined {
  return hasUnfilteredOrchestrationWaiter(input.waiters)
    ? undefined
    : input.db.getUndeliveredUnreadSequence(
        input.mailboxHandle,
        pointerExclusions(
          input,
          input.db.getOutstandingMailboxDelivery?.(input.mailboxHandle)?.messageIds
        )
      )
}

export function selectOrchestrationPointerMessageIds(
  input: PointerSelection & { excludeIds?: readonly string[] }
): string[] {
  if (hasUnfilteredOrchestrationWaiter(input.waiters)) {
    return []
  }
  const held = input.db.getOutstandingMailboxDelivery?.(input.mailboxHandle)?.messageIds
  const excludeIds = held?.length
    ? input.excludeIds?.length
      ? [...held, ...input.excludeIds]
      : held
    : input.excludeIds
  return selectUndeliveredUnreadMessageIds(input.db, input.mailboxHandle, {
    ...pointerExclusions(input, excludeIds),
    newestFirst: input.newestFirst,
    limit: ORCHESTRATION_DELIVERY_BATCH_LIMIT
  })
}

export function selectOrchestrationPointerBatch(
  input: PointerSelection
): OrchestrationPointerBatch {
  if (hasUnfilteredOrchestrationWaiter(input.waiters)) {
    return { messages: [], heldDeliveryId: undefined }
  }
  const held = input.db.getOutstandingMailboxDelivery?.(input.mailboxHandle)
  return {
    messages: input.db.getUndeliveredUnreadMessages(input.mailboxHandle, input.types, {
      ...pointerExclusions(input, held?.messageIds),
      newestFirst: input.newestFirst,
      limit: ORCHESTRATION_DELIVERY_BATCH_LIMIT
    }),
    heldDeliveryId: held?.id
  }
}

/** A pointer batch without bodies, for a session owner to decide what it takes; `pastSequence`
 *  continues after the previous page. */
export function selectOrchestrationPointerOwnership(
  input: PointerSelection & { pastSequence?: number }
): MailOwnershipRow[] {
  if (hasUnfilteredOrchestrationWaiter(input.waiters)) {
    return []
  }
  const held = input.db.getOutstandingMailboxDelivery?.(input.mailboxHandle)
  return selectUndeliveredMailOwnership(input.db, input.mailboxHandle, input.types, {
    ...pointerExclusions(input, held?.messageIds),
    newestFirst: input.newestFirst,
    pastSequence: input.pastSequence,
    limit: ORCHESTRATION_DELIVERY_BATCH_LIMIT
  })
}

export function shouldReleaseOrchestrationPointer(
  db: OrchestrationDb | null,
  mailboxHandle: string,
  messages: readonly { id: string; type: string }[],
  waiters: ReadonlySet<OrchestrationMessageWaiter> | undefined
): boolean {
  // A check that took this pointer's mail into a batch already showed it to the agent.
  const held = db?.getOutstandingMailboxDelivery?.(mailboxHandle)
  if (held && messages.some((message) => held.messageIds.includes(message.id))) {
    return true
  }
  if (messages.some((message) => messageTypeHasOrchestrationWaiter(waiters, message.type))) {
    return true
  }
  return !(
    db?.areUnreadMessages?.(
      mailboxHandle,
      messages.map((message) => message.id)
    ) ?? true
  )
}
