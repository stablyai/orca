import type { MessageType } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrchestrationCheckResult } from '#shared/orchestration/mailbox/orchestration-check-output'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { formatMessageBanner } from '../../../../orchestration/mailbox/formatting/message-formatting'
import { fitMailBatch } from '../../../../orchestration/db/messages/mail-batch-size'
import { MORE_MAIL } from '../receipt-next'
import type { CheckMailReconciliation } from './check-mail-reconciliation'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { withReplyFollowUps, exposeMessages } from './mailbox-message-receipt'
import { ORCHESTRATION_LEGACY_RUN_ID } from '../../../../../../shared/orchestration/orchestration-rpc-contract'
import type { CheckParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import type { z } from 'zod'
import { resolveCheckMailAudience } from './check-mail-audience'
import { readAudienceFilteredDirectMessages } from './check-direct-audience'
import { ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS } from '../../../../../../shared/orchestration/mailbox/orchestration-message-wait-timeout'

type CheckParamsInput = z.infer<typeof CheckParams>

export async function checkDirectMailbox(args: {
  params: CheckParamsInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  handle: string
  typeFilter: MessageType[] | undefined
  signal: AbortSignal | undefined
  reconciliation: CheckMailReconciliation
  reader: OrchestrationSessionCaller | undefined
  revalidateConsumer: () => void
  recordMutationReceipt?: (receipt: unknown) => void
  /** Only this Run id's mail, as `check --run run_unbound` asks. */
  runId?: string
}): Promise<OrchestrationCheckResult> {
  const { params, runtime, db, handle, typeFilter, signal } = args
  // Direct mail has no Delivery: say so instead of reporting a stale delivery that never existed.
  if (params.ack) {
    throw new OrchestrationError(
      'invalid_ack',
      'Direct terminal mail has no Delivery and is marked read on check; --ack is not needed or available. Omit --ack.',
      { effectsApplied: false }
    )
  }
  // Honor legacy unread:false callers for compatibility.
  const showAll = params.all === true || (params.unread === false && params.peek !== true)
  const consumeUnread = !showAll && params.peek !== true
  const readerSessionId = args.reader?.sessionId
  const audience = showAll ? null : resolveCheckMailAudience(runtime, readerSessionId)
  const readAndReturn = async () => {
    if (consumeUnread) {
      args.revalidateConsumer()
    }
    const waiting =
      audience && readerSessionId
        ? readAudienceFilteredDirectMessages({
            runtime,
            db,
            handle,
            sessionId: readerSessionId,
            audience,
            typeFilter,
            runId: args.runId
          })
        : (showAll
            ? db.inbox.getAllMessagesForHandle(handle, undefined, typeFilter, args.runId)
            : db.inbox.getUnreadMessages(handle, typeFilter, { excludeRunOwnedDirect: true })
          ).filter((message) => args.runId === undefined || message.run_id === args.runId)
    const messages = consumeUnread ? fitMailBatch(waiting) : waiting
    if (
      consumeUnread &&
      messages.some((message) => message.run_id === ORCHESTRATION_LEGACY_RUN_ID)
    ) {
      throw new OrchestrationError(
        'legacy_read_only',
        'Legacy orchestration messages are inspect-only; use --peek or --all. No acknowledgment was applied.',
        { effectsApplied: false }
      )
    }
    const respond = (visibleMessages: typeof messages) =>
      withReplyFollowUps(runtime, db, args.reader, {
        messages: exposeMessages(visibleMessages),
        count: visibleMessages.length,
        ...(messages.length < waiting.length ? { next: MORE_MAIL } : {}),
        ...(params.format || params.inject
          ? {
              formatted: visibleMessages
                .map((message) => formatMessageBanner(message, { senderRecords: db }))
                .join('\n\n')
            }
          : {})
      })
    return consumeUnread && messages.length
      ? args.reconciliation.takeDirect({
          selected: messages,
          waiting,
          revalidate: args.revalidateConsumer,
          respond,
          record: args.recordMutationReceipt
        })
      : respond(messages)
  }

  if (signal?.aborted) {
    return { messages: [], count: 0 }
  }
  const result = await readAndReturn()
  if (result.count > 0 || !params.wait) {
    return result
  }
  const deadline = Date.now() + (params.timeoutMs ?? ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS)
  for (;;) {
    // Abort on socket close to release the waiter immediately.
    const waitResult = await runtime.waitForMessage(handle, {
      typeFilter,
      timeoutMs: deadline === undefined ? undefined : Math.max(0, deadline - Date.now()),
      signal
    })
    if (signal?.aborted) {
      return { messages: [], count: 0 }
    }
    if (waitResult === 'cancelled') {
      throw new OrchestrationError(
        'consumer_fenced',
        'This direct mailbox became owned by a Run while the check was waiting.'
      )
    }
    const next = await readAndReturn()
    // A wake for other mail at this address does not answer a check for one Run id's or audience's mail.
    if (next.count > 0 || waitResult === 'timed_out' || (args.runId === undefined && !audience)) {
      return next
    }
  }
}
