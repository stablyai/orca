import type { CommandHandler } from '../../dispatch/dispatch'
import { ORCHESTRATION_HANDOFF_PROGRESS_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { printResult } from '../../output/command-result-output'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import { getOptionalPositiveIntegerValueFlag } from '../numeric-flags'
import { formatMessageReadOnlyTag } from '../../../shared/orchestration/mailbox/orchestration-check-output'
import { readTextOrFileFlag } from '../../arguments/command-body-input'
import { RuntimeClientError } from '../../runtime/connection/types'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { requirePeerMailCarrier } from '../identity/agent-server-route'
import { resolveOrchestrationTerminalHandle } from '../identity/terminal-identity'
import { withReceiptNext } from '../receipt-next-text'
import { printOrchestrationResult } from '../agent-view'
import { formatMessageViewText, toMessageView, type MessageView } from './message-agent-views'
import { resolveRecipientReference } from '../../tab-reference/copied-tab-reference'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const ORCHESTRATION_INBOX_HANDLERS: Record<string, CommandHandler> = {
  'orchestration reply': async (ctx) => {
    const { flags, client, cwd, json } = ctx
    await requirePeerMailCarrier(ctx)
    const from = await resolveOrchestrationTerminalHandle(flags, client, 'from')
    const id = getRequiredStringFlag(flags, 'id')
    const progress = flags.has('progress')
    if (progress && (flags.has('run') || flags.has('on'))) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--progress cannot be used with --run or --on.'
      )
    }
    const body = await readTextOrFileFlag(flags, cwd, 'body', true)
    if (progress) {
      const { capabilities } = await client.ensureOrchestrationContractCompatible()
      if (!capabilities.includes(ORCHESTRATION_HANDOFF_PROGRESS_RUNTIME_CAPABILITY)) {
        throw new RuntimeClientError(
          'handoff_progress_unsupported',
          'Update or restart Orca to show progress on handoff cards. Nothing was sent.'
        )
      }
    }
    const reply = await callOrchestrationMutation<RpcResultByMethod['orchestration.reply']>(
      client,
      flags,
      'orchestration.reply',
      progress
        ? { id, from, progress: body }
        : {
            id,
            body,
            run: getOptionalStringFlag(flags, 'run'),
            on: getOptionalStringFlag(flags, 'on'),
            from
          }
    )
    if ('handoffId' in reply.result) {
      printResult({ ...reply, result: reply.result }, json, (value) =>
        withReceiptNext(`Updated handoff ${value.handoffId}`, value)
      )
      return
    }
    const result = { ...reply, result: reply.result }
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, {
        fields: (value) => ({
          messageId: value.message.id,
          warnings: value.warnings?.length
            ? value.warnings.map((warning) => warning.message)
            : undefined,
          next: value.next
        })
      })
      return
    }
    printResult(result, json, (value) =>
      withReceiptNext(
        [
          `Replied ${value.message.id}`,
          ...(value.warnings ?? []).map((warning) => `Warning: ${warning.message}`)
        ].join('\n'),
        value
      )
    )
  },

  'orchestration inbox': async ({ flags, client, json }) => {
    const full = flags.has('full')
    const id = getPresentStringFlag(flags, 'id')
    const run = getPresentStringFlag(flags, 'run')
    const pendingQuestions = flags.has('pending-questions')
    const terminalFlag = getPresentStringFlag(flags, 'terminal')
    const terminal = terminalFlag
      ? await resolveRecipientReference(client, terminalFlag, { flag: '--terminal' })
      : undefined
    const result = await client.call('orchestration.inbox', {
      ...(id ? { id } : {}),
      limit: getOptionalPositiveIntegerValueFlag(flags, 'limit'),
      terminal,
      run,
      ...(pendingQuestions ? { pendingQuestions } : {})
    })
    if (id && result.result.messages.some((message) => message.id !== id)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This server ignores --id. Update Orca on it.'
      )
    }
    // Why: a server older than v1.4.257 (reachable via --environment) drops `run` and returns every Run's mail.
    if (run && result.result.messages.some((message) => message.run_id !== run)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This server ignores --run. Update Orca on it, or use --terminal run:<run_id>.'
      )
    }
    if (
      pendingQuestions &&
      result.result.messages.some((message) => message.question_status !== 'pending')
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This server ignores --pending-questions. Update Orca on it.'
      )
    }
    if (!full) {
      printOrchestrationResult(result, json, {
        fields: (value): { messages: MessageView[]; otherMailboxes?: string[] } => ({
          messages: value.messages.map((message) =>
            inboxRowView(toMessageView(message, { recipient: true }))
          ),
          ...(value.otherMailboxes ? { otherMailboxes: value.otherMailboxes } : {})
        }),
        text: (fields) =>
          fields.messages.length === 0
            ? 'No messages.'
            : fields.messages.map((view) => formatMessageViewText(view)).join('\n\n')
      })
      return
    }
    printResult(result, json, (value) => {
      if (value.count === 0) {
        return 'No messages.'
      }
      return value.messages
        .map((message) => {
          const status = message.question_status ? ` [${message.question_status}]` : ''
          const head = `${message.id}${formatMessageReadOnlyTag(message)}${status} ${message.from_handle} -> ${message.to_handle ?? '?'}: "${message.subject}"`
          if (!full) {
            return head
          }
          const parts = [head]
          if (message.body && message.body.length > 0) {
            parts.push(message.body)
          }
          if (message.payload) {
            parts.push(`[payload] ${message.payload}`)
          }
          return parts.join('\n')
        })
        .join(full ? '\n\n' : '\n')
    })
  }
}

const INBOX_BODY_PREVIEW_CHARS = 200

// A sender can put anything under an id key; only short strings are ids.
function isShortId(value: unknown): boolean {
  return typeof value === 'string' && value.length <= 64
}

// inbox is history, not delivery: rows preview the body and keep of the payload only its ids, a report's
// outcome and a question's options; check and --full print it whole.
function inboxRowView(view: MessageView): MessageView {
  const { body, payload, ...rest } = view
  const kept =
    payload && typeof payload === 'object'
      ? Object.entries(payload).flatMap(([key, value]) => {
          if (
            key === 'options' &&
            view.type === 'question' &&
            Array.isArray(value) &&
            value.length
          ) {
            const words = value.map((option) =>
              previewBody(typeof option === 'string' ? option : JSON.stringify(option))
            )
            return [[key, words]]
          }
          const short = isShortId(value) || (Array.isArray(value) && value.every(isShortId))
          return short && (/Ids?$/.test(key) || key === 'outcome') ? [[key, value]] : []
        })
      : []
  return {
    ...rest,
    ...(body
      ? {
          body: previewBody(body)
        }
      : {}),
    ...(kept.length ? { payload: Object.fromEntries(kept) } : {})
  }
}

// Code points, not UTF-16 units, so a cut never leaves half of a surrogate pair.
function previewBody(body: string): string {
  const characters = Array.from(body)
  return characters.length > INBOX_BODY_PREVIEW_CHARS
    ? `${characters.slice(0, INBOX_BODY_PREVIEW_CHARS).join('')}… (truncated; --full)`
    : body
}
