import type { MessageRow, MessageType } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MailboxDeliveryBatch } from '../../../../orchestration/db/messages/role-mailbox-delivery'
import type { OrchestrationCheckResult } from '#shared/orchestration/mailbox/orchestration-check-output'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcContext } from '../../../core'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { formatMessageBanner } from '../../../../orchestration/mailbox/formatting/message-formatting'
import {
  deliveryReceipt,
  exposeMessages,
  handsOverBatch,
  withReplyFollowUps
} from './mailbox-message-receipt'
import { interruptedAcknowledgedCheck } from '../routing'
import { routeAllMailboxPages } from './mailbox-page-routing'
import { resolveRunScope } from '../runs/run-scope'
import type { CheckParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import type { z } from 'zod'
import type { MessageWake } from '../../../../orchestration/mailbox/runtime-message-waiters'
import type {
  OrchestrationEntryCaller,
  OrchestrationSessionCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { checkRunPendingMail, type RecoveredRunChecker } from './check-run-pending-mail'
import type { CheckMailReconciliation } from './check-mail-reconciliation'
import { withTakenRunCheckNext } from '../receipt-next'
import { FEDERATION_RELAY_WAIT_REARM_MS } from '../../../../orchestration/federation/relay/federation-relay-scheduler'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { resolveRunMailboxAudienceReader } from './check-mail-audience'
import { ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS } from '../../../../../../shared/orchestration/mailbox/orchestration-message-wait-timeout'

export async function checkRunMailbox(
  args: {
    params: z.infer<typeof CheckParams>
    runtime: OrcaRuntimeService
    db: OrchestrationDb
    handle: string
    paneKey: string | undefined
    callerSession: OrchestrationEntryCaller | undefined
    reader: OrchestrationSessionCaller | undefined
    typeFilter: MessageType[] | undefined
    signal: AbortSignal | undefined
    legacyCoordinatorRunId: string | undefined
    revalidateLegacyCoordinator: (() => string) | undefined
    orchestrationCompatibilityEvidence: RpcContext['orchestrationCompatibilityEvidence']
    recordMutationReceipt: ((receipt: unknown) => void) | undefined
    reconciliation: CheckMailReconciliation
    revalidateCaller: () => void
  } & RecoveredRunChecker
): Promise<OrchestrationCheckResult> {
  const {
    params,
    runtime,
    db,
    handle,
    paneKey,
    callerSession,
    typeFilter,
    signal,
    legacyCoordinatorRunId,
    revalidateLegacyCoordinator,
    orchestrationCompatibilityEvidence
  } = args
  const routeDirectSnapshot = async (
    runId: string,
    directHandle: string,
    routePage: (throughSequence: number) => { routedCount: number; hasMore: boolean }
  ): Promise<void> => {
    const throughSequence = db.directMail.getLatestUnreadDirectMessageSequenceForRun(
      runId,
      directHandle
    )
    if (throughSequence !== undefined) {
      await routeAllMailboxPages(() => routePage(throughSequence), signal)
    }
  }
  const run = resolveRunScope(runtime, {
    runId: params.run,
    callerTerminalHandle: handle,
    callerPaneKey: paneKey,
    callerSession,
    requireCurrentConsumer: true,
    legacyCoordinatorRunId,
    callerEvidence: orchestrationCompatibilityEvidence
  })
  const generation = run.consumer_generation
  const address = `run:${run.id}`
  runtime.ensureOrchestrationFederationRelay(run.id)
  await routeDirectSnapshot(run.id, handle, (throughSequence) =>
    db.directMail.routeUnreadDirectMessagesToRunMailbox(run.id, handle, throughSequence)
  )
  const coordinatorHandle = run.coordinator_handle
  if (coordinatorHandle && coordinatorHandle !== handle) {
    await routeDirectSnapshot(run.id, coordinatorHandle, (throughSequence) =>
      db.directMail.routeUnreadDirectMessagesToRunMailbox(
        run.id,
        coordinatorHandle,
        throughSequence
      )
    )
  }
  const revalidateConsumer = (): void => {
    args.revalidateCaller()
    revalidateLegacyCoordinator?.()
    const currentRun = resolveRunScope(runtime, {
      runId: run.id,
      callerTerminalHandle: handle,
      callerPaneKey: paneKey,
      callerSession,
      requireCurrentConsumer: true,
      legacyCoordinatorRunId,
      callerEvidence: orchestrationCompatibilityEvidence
    })
    if (currentRun.consumer_generation !== generation) {
      throw new OrchestrationError(
        'consumer_fenced',
        'This mailbox consumer was replaced while routing pending mail.'
      )
    }
  }
  revalidateConsumer()

  const pending = await checkRunPendingMail({ ...args, run, revalidateConsumer })
  if (handsOverBatch(pending.result)) {
    return pending.result
  }
  try {
    revalidateConsumer()
  } catch (error) {
    if (pending.acknowledged) {
      return interruptedAcknowledgedCheck(run.id, pending.acknowledged, 'consumer_fenced')
    }
    throw error
  }
  if (pending.result) {
    return pending.result
  }
  const acknowledged = pending.acknowledged
  if (params.all || (params.unread === false && !params.peek)) {
    const messages = db.runDeliveries.getRunMailboxHistory(run.id, 100, typeFilter)
    const result = {
      messages: exposeMessages(messages),
      count: messages.length,
      acknowledged: acknowledged ?? null
    }
    if (params.format || params.inject) {
      return {
        ...result,
        formatted: messages
          .map((message) => formatMessageBanner(message, { senderRecords: db }))
          .join('\n\n'),
        runId: run.id
      }
    }
    return { ...result, runId: run.id }
  }

  const peekResult = (messages: MessageRow[]) => ({
    runId: run.id,
    messages: exposeMessages(messages),
    count: messages.length,
    acknowledged: acknowledged ?? null,
    ...(params.format || params.inject
      ? {
          formatted: messages
            .map((message) => formatMessageBanner(message, { senderRecords: db }))
            .join('\n\n')
        }
      : {})
  })
  const audienceReader = resolveRunMailboxAudienceReader({
    runtime,
    db,
    runId: run.id,
    consumerGeneration: generation,
    sessionId: args.reader?.sessionId ?? currentRunCoordinatorOrcaSessionId(run) ?? undefined
  })
  const readPeek = () =>
    audienceReader
      ? audienceReader.readPeek(100, typeFilter)
      : db.runDeliveries.getUnreadRunMailbox(run.id, 100, typeFilter)
  const result = (batch: MailboxDeliveryBatch | undefined) => {
    const receipt = deliveryReceipt({
      db,
      mailbox: { runId: run.id },
      batch,
      acknowledged,
      format: params.format === true || params.inject === true
    })
    return batch?.finalResponse
      ? receipt
      : withReplyFollowUps(args.runtime, db, args.reader, receipt)
  }
  const takeDelivery = (wakeTypes?: MessageType[], wake?: MessageWake) =>
    args.reconciliation.takeRole({
      mailbox: {
        runId: run.id,
        mailboxHandle: address,
        consumerGeneration: generation,
        wakeTypes,
        ...(audienceReader
          ? {
              filterMessages: audienceReader.filterMessages,
              selectMessageIds: audienceReader.selectDeliveryIds,
              audienceScope: audienceReader.audience
            }
          : {})
      },
      revalidate: revalidateConsumer,
      respond: (batch) =>
        batch?.finalResponse
          ? result(batch)
          : withTakenRunCheckNext(
              db,
              result(batch),
              run.id,
              audienceReader
                ? () =>
                    Boolean(batch?.hasMoreAudienceUnread) ||
                    audienceReader.selectDeliveryIds(1).messageIds.length > 0
                : undefined
            ),
      record: args.recordMutationReceipt,
      wake
    })
  if (params.peek) {
    const peeked = readPeek()
    if (peeked.length > 0 || !params.wait) {
      return peekResult(peeked)
    }
  } else {
    const current = await takeDelivery(params.wait ? typeFilter : undefined)
    if (current || !params.wait) {
      return result(current)
    }
  }

  const deadline = Date.now() + (params.timeoutMs ?? ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS)
  const runCheck = Promise.withResolvers<void>()
  const stillReads = (): boolean => {
    try {
      revalidateConsumer()
      return true
    } catch {
      return false
    }
  }
  const rearmRelays = setInterval(() => {
    try {
      runtime.ensureOrchestrationFederationRelay(run.id, { keepAwake: true })
    } catch (error) {
      console.warn('[orchestration] federation relay re-arm failed during check --wait', error)
    }
  }, FEDERATION_RELAY_WAIT_REARM_MS)
  rearmRelays.unref?.()
  try {
    for (;;) {
      const remainingMs = deadline === undefined ? undefined : Math.max(0, deadline - Date.now())
      const waitResult =
        remainingMs === 0
          ? 'timed_out'
          : await runtime.waitForMessage(address, {
              typeFilter: typeFilter as string[] | undefined,
              timeoutMs: remainingMs,
              runCheck: runCheck.promise,
              stillReads,
              signal
            })
      try {
        revalidateConsumer()
      } catch (error) {
        if (!acknowledged) {
          throw error
        }
        return interruptedAcknowledgedCheck(run.id, acknowledged, 'consumer_fenced')
      }
      const latestRun = db.runs.getRun(run.id)
      if (!latestRun || latestRun.consumer_generation !== generation) {
        if (acknowledged) {
          return interruptedAcknowledgedCheck(run.id, acknowledged, 'consumer_fenced')
        }
        throw new OrchestrationError(
          'consumer_fenced',
          'This mailbox consumer was replaced while waiting.'
        )
      }
      if (waitResult === 'timed_out' || waitResult === 'cancelled') {
        const ended = {
          timedOut: waitResult === 'timed_out',
          cancelled: waitResult === 'cancelled',
          connectionLost: waitResult === 'cancelled' && signal?.aborted === true
        }
        return params.peek ? { ...peekResult([]), ...ended } : { ...result(undefined), ...ended }
      }
      if (params.peek) {
        const peeked = readPeek()
        if (peeked.length > 0 || !audienceReader) {
          return { ...peekResult(peeked), timedOut: false, cancelled: false, connectionLost: false }
        }
        continue
      }
      const batch = await takeDelivery(typeFilter, waitResult)
      if (batch || !audienceReader) {
        return result(batch)
      }
    }
  } finally {
    runCheck.resolve()
    clearInterval(rearmRelays)
  }
}
