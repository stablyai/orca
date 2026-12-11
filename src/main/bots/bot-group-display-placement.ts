import type { z } from 'zod'
import {
  botGroupDisplayParent,
  sameBotGroupRoom,
  type BotGroupDisplayPlacement
} from '../../shared/bots/bot-group-display-placement'
import type { BotGroupReparent } from '../../shared/bots/bot-group-command-schemas'
import type { BotGroupMessage } from '../../shared/bots/bot-group-schema'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { BotGroupRuntime } from './bot-group-runtime'
import { botGroupReportId } from '../../shared/bots/bot-group-report'
import type { BotGroupStore } from './bot-group-store'

export function resolveBotGroupDisplayPlacement(
  store: BotGroupStore,
  source: Pick<BotGroupMessage, 'id' | 'groupId' | 'threadId'>,
  placement: BotGroupDisplayPlacement | undefined
) {
  if (placement?.kind !== 'attach') {
    return { placement, parent: undefined }
  }
  if (placement.messageId === source.id) {
    throw new Error('A group message cannot be attached to itself.')
  }
  const parent = store.message(placement.messageId)
  if (!parent || !sameBotGroupRoom(source, parent)) {
    throw new Error('The display parent must be an existing message in the same room.')
  }
  const { operationId } = placement
  if (
    operationId === undefined ||
    operationId === parent.reportOperationId ||
    parent.turns.some((turn) => turn.operationId === operationId)
  ) {
    return { placement, parent }
  }
  const [turn] = parent.turns
  if (
    parent.turns.length === 1 &&
    turn.mailbox &&
    store.operationMessage(operationId)?.id === parent.id
  ) {
    return { placement: { ...placement, operationId: turn.operationId }, parent }
  }
  throw new Error('The display parent does not have that turn.')
}

export function botGroupDisplayTarget(
  ...args: Parameters<typeof resolveBotGroupDisplayPlacement>
): BotGroupMessage | undefined {
  return resolveBotGroupDisplayPlacement(...args).parent
}

function assertNoDisplayCycle(
  store: BotGroupStore,
  source: BotGroupMessage,
  parent: BotGroupMessage | null | undefined
): void {
  const seen = new Set([source.id])
  while (parent && sameBotGroupRoom(source, parent)) {
    if (seen.has(parent.id)) {
      throw new Error('Attaching this message would create a display cycle.')
    }
    seen.add(parent.id)
    const next = botGroupDisplayParent(
      parent,
      (id) => store.message(botGroupReportId(id)) ?? store.operationMessage(id)
    )
    parent = next ? store.message(next.messageId) : null
  }
}

export function validateBotGroupDisplayMove(
  store: BotGroupStore,
  message: BotGroupMessage,
  placement: BotGroupDisplayPlacement
): void {
  assertNoDisplayCycle(store, message, botGroupDisplayTarget(store, message, placement))
}

export function reparentBotGroupMessage(
  groups: BotGroupRuntime,
  { groupId, threadId, messageId, displayPlacement }: z.infer<typeof BotGroupReparent>
): Promise<void> {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const room = { groupId, threadId }
    groups.store.room(groupId, threadId)
    const message = groups.store.message(messageId)
    if (!message || !sameBotGroupRoom(room, message)) {
      throw new Error('The message to move must exist in this room.')
    }
    const resolved = resolveBotGroupDisplayPlacement(groups.store, message, displayPlacement)
    const placement = resolved.placement ?? displayPlacement
    assertNoDisplayCycle(groups.store, message, resolved.parent)
    const current = message.displayPlacement
    if (
      (current?.kind === 'root' && placement.kind === 'root') ||
      (current?.kind === 'attach' &&
        placement.kind === 'attach' &&
        current.messageId === placement.messageId &&
        current.operationId === placement.operationId)
    ) {
      return
    }
    groups.store.setDisplayPlacement(message, placement)
    groups.changed(groupId)
  })
}
