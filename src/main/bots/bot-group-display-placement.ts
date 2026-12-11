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
import type { BotGroupStore } from './bot-group-store'
import { botGroupReportId } from '../../shared/bots/bot-group-report'

export function botGroupDisplayTarget(
  store: BotGroupStore,
  source: Pick<BotGroupMessage, 'id' | 'groupId' | 'threadId'>,
  placement: BotGroupDisplayPlacement | undefined
): BotGroupMessage | undefined {
  if (placement?.kind !== 'attach') {
    return undefined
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
    operationId !== undefined &&
    operationId !== parent.reportOperationId &&
    !parent.turns.some((turn) => turn.operationId === operationId)
  ) {
    throw new Error('The display parent does not have that turn.')
  }
  return parent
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
    validateBotGroupDisplayMove(groups.store, message, displayPlacement)
    const current = message.displayPlacement
    if (
      (current?.kind === 'root' && displayPlacement.kind === 'root') ||
      (current?.kind === 'attach' &&
        displayPlacement.kind === 'attach' &&
        current.messageId === displayPlacement.messageId &&
        current.operationId === displayPlacement.operationId)
    ) {
      return
    }
    groups.store.setDisplayPlacement(message, displayPlacement)
    groups.changed(groupId)
  })
}
