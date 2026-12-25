import { printResult } from '../../output/command-result-output'
import { printOrchestrationResult } from '../agent-view'
import { withReceiptNext } from '../receipt-next-text'
import { formatWorkerStart } from '../workers/worker-output'
import { WORKER_FOLLOW_UP_VIEW } from '../workers/worker-start-agent-view'
import { withResolvedNextCommands } from '../recovery/orchestration-mutation-recovery'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import type { SendInterruptStatus } from '#shared/rpc-contract/orchestration/orchestration-params'
import type { OrchestrationSendResult } from '#shared/orchestration/mailbox/orchestration-send-result'
import { formatSendAgentReceipt } from './send-interrupt-options'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'

const DUPLICATE_WITHOUT_MESSAGE_TEXT =
  'An identical request was already made, so nothing new was sent. Orca has no message to show for it and cannot confirm the bot received it.'
// Older hosts say this even when no message was stored.
const UNCONFIRMED_RECEIPT_NEXT = /already has this request, so no second message was sent\.$/

export function printSendReceipt(
  result: RuntimeRpcSuccess<OrchestrationSendResult>,
  json: boolean,
  full: boolean
): void {
  if (!full) {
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

type SendFields = {
  messageId?: string
  duplicate?: true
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
