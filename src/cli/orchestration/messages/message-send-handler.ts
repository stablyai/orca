import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { printOrchestrationResult } from '../agent-view'
import { withReceiptNext } from '../receipt-next-text'
import { formatWorkerStart } from '../workers/worker-output'
import { WORKER_FOLLOW_UP_VIEW } from '../workers/worker-start-agent-view'
import { withResolvedNextCommands } from '../recovery/orchestration-mutation-recovery'
import {
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentNonBlankRepeatedStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import { readTextOrFileFlag } from '../../arguments/command-body-input'
import { readInjectedAgentSessionId } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { readCallerPaneKey } from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import {
  INTERRUPT_UNAVAILABLE,
  ORCHESTRATION_SEND_HANDOVER_TYPE,
  SEND_FOR_QUESTION_EMPTY_ERROR,
  sendHandoverArgumentError,
  sendInterruptArgumentError,
  WORKER_DONE_BLANK_BODY_ERROR,
  type SendInterruptStatus
} from '../../../shared/rpc-contract/orchestration/orchestration-params'
import { requireWorkerDoneSettlement } from '../workers/orchestration-worker-settlement'
import { getOptionalStructuredMessagePayload } from './message-payload'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { isDevCliInvocation } from '../recovery/runtime-compatibility'
import { refuseAgentServerRoute, requirePeerMailCarrier } from '../identity/agent-server-route'
import {
  resolveOrchestrationTerminalHandle,
  throwNoActiveSenderTerminal
} from '../identity/terminal-identity'
import { resolveCallerFilePath } from '../../arguments/caller-file-path'
import { resolveRecipientReference } from '../../tab-reference/copied-tab-reference'
import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
import { isBackgroundWakeSender } from '../../../shared/orchestration/mailbox/background-wake-sender'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type {
  OrchestrationSendResult,
  OrchestrationUnsentResult
} from '#shared/orchestration/mailbox/orchestration-send-result'
import {
  buildSendCallOptions,
  formatSendAgentReceipt,
  resolveSendDeliveryOptions
} from './send-interrupt-options'

const WORKER_DONE_RETRY_MS = 120_000
const DUPLICATE_WITHOUT_MESSAGE_TEXT =
  'An identical request was already made, so nothing new was sent. Orca has no message to show for it and cannot confirm the bot received it.'
// Older hosts say this even when no message was stored.
const UNCONFIRMED_RECEIPT_NEXT = /already has this request, so no second message was sent\.$/

function getLifecycleGroupRecipientError(type: 'worker_done' | 'heartbeat'): string {
  return `${type} messages belong to one exact Dispatch and cannot target a group address.`
}

function rejectLifecycleGroupRecipient(type: string | undefined, to: string): void {
  if ((type === 'worker_done' || type === 'heartbeat') && to.startsWith('@')) {
    throw new RuntimeClientError('invalid_argument', getLifecycleGroupRecipientError(type))
  }
}

export const ORCHESTRATION_SEND_HANDLER: Record<string, CommandHandler> = {
  'orchestration send': async (ctx) => {
    const { flags, client, cwd, json } = ctx
    // An empty --type/--to/--chat/--item/--run/--thread-id/--on/--on-client must fail, not fall back to the host default: status, the caller's own Run, the Home Chat, this Orca.
    const type = getPresentStringFlag(flags, 'type')
    const toFlag = getPresentStringFlag(flags, 'to')
    const chat = getPresentStringFlag(flags, 'chat')
    const item = getPresentStringFlag(flags, 'item')
    const run = getPresentStringFlag(flags, 'run')
    const threadId = getPresentStringFlag(flags, 'thread-id')
    const on = getPresentStringFlag(flags, 'on')
    const onClient = getPresentStringFlag(flags, 'on-client')
    const files = attachedFiles(flags, cwd)
    const body = await readTextOrFileFlag(flags, cwd, 'body', false)
    // Older runtimes read '' as no body and complete the Task without its report.
    if (type === 'worker_done' && body?.trim() === '') {
      throw new RuntimeClientError('invalid_argument', WORKER_DONE_BLANK_BODY_ERROR)
    }
    const rawForQuestion = getOptionalStringFlagAllowingEmpty(flags, 'for')
    const forQuestion = rawForQuestion?.trim()
    if (rawForQuestion !== undefined && forQuestion === '') {
      throw new RuntimeClientError('invalid_argument', SEND_FOR_QUESTION_EMPTY_ERROR)
    }
    const outcome = getOptionalStringFlag(flags, 'outcome')
    if (type !== 'worker_done' && outcome !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--outcome is only valid with --type worker_done.'
      )
    }
    // Read before any runtime call so a blank or shell-mangled --payload fails without touching the host.
    const payload = getOptionalStructuredMessagePayload(flags)
    const handover = type === ORCHESTRATION_SEND_HANDOVER_TYPE
    if (handover) {
      const error = sendHandoverArgumentError({
        to: toFlag,
        chat,
        files: files.files,
        on,
        onClient,
        forQuestion,
        interrupt: flags.get('interrupt') === true,
        delivery: getOptionalStringFlag(flags, 'delivery'),
        threadId,
        run,
        payload
      })
      if (error) {
        throw new RuntimeClientError('invalid_argument', error)
      }
    }
    await refuseAgentServerRoute('send', ctx)
    await requirePeerMailCarrier(ctx)
    // With --on the recipient lives on that server, so this Orca's tabs cannot name it.
    const to = toFlag
      ? await resolveRecipientReference(client, toFlag, {
          remote: Boolean(on)
        })
      : toFlag
    if (to) {
      rejectLifecycleGroupRecipient(type, to)
    }
    if (
      (type === 'worker_done' || type === 'heartbeat') &&
      !getOptionalStringFlag(flags, 'from') &&
      !process.env.ORCA_TERMINAL_HANDLE &&
      !readInjectedAgentSessionId()
    ) {
      // Focus cannot establish lifecycle ownership; never guess a worker for an identity-less subprocess.
      throwNoActiveSenderTerminal()
    }

    const {
      interrupt,
      delivery,
      runtimeId: deliveryRuntimeId
    } = await resolveSendDeliveryOptions(flags, client, type)

    // Preserve the env handle across remints for older runtimes' lifecycle ownership checks.
    // A background job's wake keeps its sender name; the host still binds the session it runs as.
    const declared = getOptionalStringFlag(flags, 'from')
    const from = isBackgroundWakeSender(declared)
      ? declared
      : await resolveOrchestrationTerminalHandle(flags, client, 'from')
    const sendParams = {
      from,
      to,
      chat,
      item,
      ...(forQuestion !== undefined ? { forQuestion } : {}),
      ...files,
      run,
      on,
      onClient,
      subject: getRequiredStringFlag(flags, 'subject'),
      body,
      type,
      priority: getOptionalStringFlag(flags, 'priority'),
      threadId,
      payload,
      // Pane keys survive remints; sessions instead authenticate by injected id, never inherited pane keys.
      senderPaneKey:
        from === undefined || readInjectedAgentSessionId()
          ? undefined
          : readCallerPaneKey(process.env),
      waitForLifecycleSettlement: type === 'worker_done' ? true : undefined,
      ...(interrupt ? { interrupt: true } : {}),
      ...(delivery ? { delivery } : {}),
      devMode: isDevCliInvocation()
    }
    if (interrupt) {
      const error = sendInterruptArgumentError(sendParams)
      if (error) {
        throw new RuntimeClientError('invalid_argument', error)
      }
    }
    const dispatchCapability = getOptionalStringFlag(flags, 'dispatch-capability')
    const sendOptions = buildSendCallOptions(
      dispatchCapability,
      interrupt,
      delivery,
      deliveryRuntimeId,
      sendParams,
      handover
    )
    const response = await callOrchestrationMutation<
      Exclude<RpcResultByMethod['orchestration.send'], OrchestrationUnsentResult>
    >(
      client,
      flags,
      'orchestration.send',
      sendParams,
      sendOptions,
      // Workers report once before ending their turn; retry outages and timeouts so worker_done is not lost.
      // The 120 s budget bounds retry starts: a backoff must fit inside it, and a retry starts only if
      // it is still open after the backoff. Each attempt can then wait out the send's own inactivity
      // timeout (110 s, refreshed by keepalives) plus connection setup, so the whole send can run past
      // 120 s. After a timeout, a possibly delivered report gets exactly one replay, never a fresh send.
      type === 'worker_done' ? WORKER_DONE_RETRY_MS : 0
    )
    const result: typeof response =
      interrupt && !response.result.interrupt
        ? { ...response, result: { ...response.result, interrupt: INTERRUPT_UNAVAILABLE } }
        : response
    await requireWorkerDoneSettlement(client, type, sendParams.payload, result.result)
    if ('lifecycle' in result.result && result.result.lifecycle?.action === 'rejected') {
      throw new RuntimeClientError(result.result.lifecycle.code, result.result.lifecycle.reason)
    }
    if (!flags.has('full')) {
      if ('delivery' in result.result) {
        const followUp = withResolvedNextCommands(result.result)
        printOrchestrationResult({ ...result, result: followUp }, json, {
          ...WORKER_FOLLOW_UP_VIEW,
          fields: (value) => ({
            ...WORKER_FOLLOW_UP_VIEW.fields(value),
            interrupt: value.interrupt
          }),
          text: formatSendAgentReceipt
        })
      } else {
        printOrchestrationResult({ ...result, result: result.result }, json, {
          fields: sendFields,
          text: (fields) =>
            fields.duplicate
              ? `${DUPLICATE_WITHOUT_MESSAGE_TEXT}\n${formatSendAgentReceipt({ ...fields, next: confirmedNext(fields.next) })}`
              : formatSendAgentReceipt(fields)
        })
      }
      return
    }
    if ('delivery' in result.result && result.result.state !== 'ready') {
      process.exitCode = 1
    }
    const rendered =
      'delivery' in result.result
        ? { ...result, result: withResolvedNextCommands(result.result) }
        : result
    printResult(rendered, json, (value) => {
      const warnings = 'warnings' in value ? (value.warnings ?? []) : []
      const unlinked = formatUnlinkedQuestion(value)
      const withWarnings = (line: string, receipt: { next?: string } = value): string =>
        withReceiptNext(
          [
            line,
            ...(unlinked ? [`Question not linked: ${unlinked}`] : []),
            ...warnings.map((warning) => `Warning: ${warning.message}`),
            ...(value.interrupt
              ? [`interrupt: ${escapeTerminalControlCharacters(value.interrupt, true)}`]
              : [])
          ].join('\n'),
          receipt
        )
      if ('message' in value) {
        const lifecycle = 'lifecycle' in value ? value.lifecycle : undefined
        const autoRelease =
          lifecycle && 'autoReleaseAt' in lifecycle && lifecycle.autoReleaseAt
            ? ` (terminal auto-release at ${lifecycle.autoReleaseAt})`
            : ''
        return withWarnings(`Sent ${value.message.id}${autoRelease}`)
      }
      if ('delivery' in value) {
        return withWarnings(
          `Follow-up of ${value.followUpOf} (${value.delivery})\n${formatWorkerStart(
            // The mode line describes a new launch; only a fresh start is one.
            value.delivery === 'started_fresh' ? value : { ...value, mode: undefined }
          )}`
        )
      }
      if ('recorded' in value) {
        return withWarnings(
          'item' in value.recorded
            ? `Status recorded on item ${value.recorded.item} of ${value.recorded.bot}`
            : `Progress note recorded on task ${value.recorded.taskId} (${value.recorded.dispatchId})`
        )
      }
      if ('handover' in value) {
        return withWarnings(formatFullHandoverReceipt(value.handover))
      }
      if ('relay' in value) {
        const target =
          value.relay.destination === 'worker'
            ? `worker Dispatch ${value.relay.dispatchId}`
            : `Run home (Dispatch ${value.relay.dispatchId})`
        return withWarnings(`Queued ${value.relay.messageId} for ${target}`)
      }
      if (!('messages' in value)) {
        return withWarnings(DUPLICATE_WITHOUT_MESSAGE_TEXT, { next: confirmedNext(value.next) })
      }
      return withWarnings(
        `Sent ${value.messages.length} message${value.messages.length === 1 ? '' : 's'} to ${value.recipients} recipient${value.recipients === 1 ? '' : 's'}`
      )
    })
  }
}

type SendFields = {
  messageId?: string
  duplicate?: true
  handedOverTo?: string
  targetSessionId?: string
  delivery?: 'delivered' | 'queued' | 'pending'
  createdChat?: true
  transferredItem?: number
  itemNotTransferred?: number
  itemNotTransferredReason?: string
  itemTransferUncertain?: number
  itemTransferUncertainReason?: string
  recordedOnItem?: number
  recordedOnTask?: string
  messageIds?: string[]
  recipients?: number
  dispatchId?: string
  queuedFor?: 'run_home' | 'worker'
  lifecycle?: string
  autoReleaseAt?: string
  questionNotLinked?: string
  warnings?: string[]
  interrupt?: SendInterruptStatus
  next?: string
}

function formatFullHandoverReceipt(
  handover: Extract<OrchestrationSendResult, { handover: object }>['handover']
): string {
  const label = handover.targetChatTitle
    ? `${handover.botName} chat "${handover.targetChatTitle}" (${handover.targetChatId})`
    : `${handover.botName} chat ${handover.targetChatId}`
  const status = handover.queued
    ? 'queued behind active turn, not yet accepted, one-way'
    : handover.pending
      ? 'pending acceptance, one-way'
      : 'one-way, no reply expected'
  const itemNote = handover.transferredItem
    ? `; transferred item #${handover.transferredItem.number}`
    : handover.itemTransferUncertain
      ? `; item #${handover.itemTransferUncertain.number} transfer unconfirmed: ${handover.itemTransferUncertain.reason}`
      : handover.itemNotTransferred
        ? `; item #${handover.itemNotTransferred.number} not transferred: ${handover.itemNotTransferred.reason}`
        : ''
  return `Handed over to ${label} (${status}${itemNote})`
}

function confirmedNext(next: string | undefined): string | undefined {
  return next && !UNCONFIRMED_RECEIPT_NEXT.test(next) ? next : undefined
}

function formatUnlinkedQuestion(value: OrchestrationSendResult): string | undefined {
  const fq = 'forQuestion' in value ? value.forQuestion : undefined
  return fq && !fq.linked ? `${fq.question}: ${fq.why ?? 'not linked'}` : undefined
}

// The message row echoes what the caller just sent; only its id is new.
function sendFields(value: Exclude<OrchestrationSendResult, { delivery: string }>): SendFields {
  const lifecycle = 'lifecycle' in value ? value.lifecycle : undefined
  const common = {
    lifecycle: lifecycle?.action,
    autoReleaseAt: lifecycle && 'autoReleaseAt' in lifecycle ? lifecycle.autoReleaseAt : undefined,
    questionNotLinked: formatUnlinkedQuestion(value),
    warnings: value.warnings?.length ? value.warnings.map((warning) => warning.message) : undefined,
    interrupt: value.interrupt,
    next: value.next
  }
  if ('message' in value) {
    return { messageId: value.message.id, ...common }
  }
  if ('recorded' in value) {
    return 'item' in value.recorded
      ? { recordedOnItem: value.recorded.item, ...common }
      : { recordedOnTask: value.recorded.taskId, dispatchId: value.recorded.dispatchId, ...common }
  }
  if ('handover' in value) {
    return {
      handedOverTo: value.handover.targetChatId,
      targetSessionId: value.handover.targetSessionId,
      delivery: value.handover.queued ? 'queued' : value.handover.pending ? 'pending' : 'delivered',
      ...(value.handover.createdChat ? { createdChat: true } : {}),
      ...(value.handover.transferredItem
        ? { transferredItem: value.handover.transferredItem.number }
        : {}),
      ...(value.handover.itemNotTransferred
        ? {
            itemNotTransferred: value.handover.itemNotTransferred.number,
            itemNotTransferredReason: value.handover.itemNotTransferred.reason
          }
        : {}),
      ...(value.handover.itemTransferUncertain
        ? {
            itemTransferUncertain: value.handover.itemTransferUncertain.number,
            itemTransferUncertainReason: value.handover.itemTransferUncertain.reason
          }
        : {}),
      ...common
    }
  }
  if ('relay' in value) {
    return {
      messageId: value.relay.messageId,
      dispatchId: value.relay.dispatchId,
      queuedFor: value.relay.destination ?? 'run_home',
      ...common
    }
  }
  if (!('messages' in value)) {
    return { duplicate: true, ...common }
  }
  return {
    messageIds: value.messages.map((message) => message.id),
    recipients: value.recipients,
    ...common
  }
}

/** `--file`, each by its full path from the caller's folder. */
function attachedFiles(flags: Map<string, string | boolean>, cwd: string): { files?: string[] } {
  const files = getPresentNonBlankRepeatedStringFlag(flags, 'file').map((path) =>
    resolveCallerFilePath(path, cwd)
  )
  return files.length > 0 ? { files } : {}
}
