import type { z } from 'zod'
import type {
  BotGroupCorrect,
  BotGroupDisplayPlacement,
  BotGroupMessage
} from '../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { bindCorrectionOwner } from './bot-group-correction-owner'
import {
  clarify,
  readCorrectionRequest,
  resolveCorrectionReference
} from './bot-group-correction-request'
import { takeOverBotGroupTopic } from './bot-group-correction-takeover'
import {
  resolveBotGroupDisplayPlacement,
  validateBotGroupDisplayMove
} from './bot-group-display-placement'
import type { BotGroupRuntime } from './bot-group-runtime'

export async function correctBotGroupMessage(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupCorrect>
) {
  const binding = await bindCorrectionOwner(groups, input)
  const { owner } = await binding.verify()
  const request = await readCorrectionRequest(owner.text, binding.bot.name)
  if (request.kind === 'clarify') {
    return request
  }
  if (request.kind === 'takeover') {
    return takeOverBotGroupTopic(groups, binding, request.member, (owner) =>
      references(groups, owner)(request.target)
    )
  }
  return runKeyedSerializedOperation(groups.queues, binding.group.id, async () => {
    const { owner } = await binding.verify()
    const resolve = references(groups, owner)
    const target = resolve(request.kind === 'split' ? request.subject : request.target)
    if (!target) {
      return clarify('Which message or topic did you mean? Reply to it or give its message ID.')
    }
    const source = request.kind === 'move' ? resolve(request.subject) : target
    if (!source) {
      return clarify('Which message should I move? Reply to it or give its message ID.')
    }
    if (source.operationId && source.message.turns.length > 1) {
      return clarify('Do you want to move the whole post? Reply to the post itself to confirm.')
    }
    const placement: BotGroupDisplayPlacement =
      request.kind === 'split'
        ? { kind: 'root' }
        : {
            kind: 'attach',
            messageId: target.message.id,
            ...(target.operationId ? { operationId: target.operationId } : {})
          }
    await binding.verify()
    validateBotGroupDisplayMove(groups.store, source.message, placement)
    const before = source.message.displayPlacement
    if (
      before?.kind !== placement.kind ||
      (before.kind === 'attach' &&
        placement.kind === 'attach' &&
        (before.messageId !== placement.messageId || before.operationId !== placement.operationId))
    ) {
      groups.store.setDisplayPlacement(source.message, placement)
      groups.changed(owner.groupId)
    }
    return { kind: request.kind, messageId: source.message.id, displayPlacement: placement }
  })
}

function references(groups: BotGroupRuntime, owner: BotGroupMessage) {
  let history: BotGroupMessage[] | undefined
  return (input: Parameters<typeof resolveCorrectionReference>[2]) => {
    const target = resolveCorrectionReference(
      groups.store,
      owner,
      input,
      () =>
        (history ??= groups.store.roomMessages(
          owner.groupId,
          owner.threadId,
          Number.MAX_SAFE_INTEGER,
          owner.sequence
        ))
    )
    if (!target?.operationId) {
      return target
    }
    const { placement } = resolveBotGroupDisplayPlacement(groups.store, owner, {
      kind: 'attach',
      messageId: target.message.id,
      operationId: target.operationId
    })
    return placement?.kind === 'attach' ? { ...target, operationId: placement.operationId } : target
  }
}
