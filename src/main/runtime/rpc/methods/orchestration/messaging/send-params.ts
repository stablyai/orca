import { z } from 'zod'
import { parseBotAddress } from '#shared/bot-roster'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import {
  OptionalString,
  OptionalPlainString,
  OptionalBoolean,
  requiredString
} from '../../../../../../shared/rpc-contract/rpc-param-primitives'
import { isGroupAddress } from '../../../../orchestration/addressing/groups/group-addressing'
import { MESSAGE_TYPES } from '../../../../orchestration/db/orchestration-records'
import {
  getLifecycleGroupRecipientError,
  isDispatchMutationMessageType,
  SEND_FOR_QUESTION_EMPTY_ERROR,
  sendInterruptArgumentError,
  WORKER_DONE_BLANK_BODY_ERROR
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { lazyZodSchema } from '../../../../../../shared/schema/lazy-zod-schema'
import { storedSenderName } from '../../../../../../shared/orchestration/mailbox/background-wake-sender'

const SEND_MESSAGE_PRIORITIES = ['normal', 'high', 'urgent'] as const
const SEND_MESSAGE_PRIORITY_ERROR = `Invalid --priority. Expected one of: ${SEND_MESSAGE_PRIORITIES.join(', ')}.`

const SEND_MESSAGE_TYPE_ERROR = [
  `Invalid --type. Expected one of: ${MESSAGE_TYPES.join(', ')}.`,
  'To answer a worker question, use the same Orca CLI executable with orchestration reply --id <msg_id> --body <text>.'
].join(' ')

export const SendParams = lazyZodSchema(() =>
  z
    .object({
      to: OptionalString,
      subject: requiredString('Missing --subject'),
      from: OptionalString,
      // Kept as '' until the worker_done check below runs, then normalized to undefined.
      body: OptionalPlainString,
      type: z
        .enum(MESSAGE_TYPES, {
          error: SEND_MESSAGE_TYPE_ERROR
        })
        .optional(),
      priority: z
        .enum(SEND_MESSAGE_PRIORITIES, {
          error: SEND_MESSAGE_PRIORITY_ERROR
        })
        .optional(),
      threadId: OptionalString,
      deadlineMs: z
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER / 2)
        .optional(),
      remindAfterMs: z.int().positive().optional(),
      payload: OptionalString,
      // Use remint-stable pane keys to attest worker_done/heartbeat; from handles only route.
      senderPaneKey: OptionalString,
      run: OptionalString,
      /** With `to: bot:<name>`, the one of that bot's chats the mail lands in instead of its Home Chat;
       *  `new` starts a new chat for it. */
      chat: OptionalString,
      /** With `to: bot:<name>`, an item number: the mail lands in the chat that owns it. With
       *  `to: dispatch:<id>` of a finished worker, its follow-up is for that item, as `worker-start --item`. */
      item: OptionalString,
      /** With `item`: files on this computer, sent with the mail into the item's chat. */
      files: z.array(z.string().min(1).max(4096)).max(30).optional(),
      // A paired server: this Orca carries the mail there and the replies back (`send --on`).
      on: OptionalString,
      // A paired computer's agent: it pulls the mail while connected and decides there (`send --on-client`).
      // Supplied but empty is refused, never read as a local send.
      onClient: z.string().trim().min(1, 'Missing --on-client computer').optional(),
      /** With `to: dispatch:<id>`, the question this worker is directed to answer (`--for <message id>`),
       *  linked when the caller took it or reads the mailbox it sits in; otherwise the send goes ahead unlinked. */
      forQuestion: z.string().trim().min(1, SEND_FOR_QUESTION_EMPTY_ERROR).optional(),
      /** Stop a busy worker's current turn (its chat interrupt or terminal Stop key) so this message delivers as its next turn. */
      interrupt: OptionalBoolean,
      /** Delivery mode: `queue` (default) queues when busy/held; `immediate` refuses busy, held, or settled workers. */
      delivery: z.enum(['queue', 'immediate']).optional(),
      waitForLifecycleSettlement: OptionalBoolean,
      devMode: OptionalBoolean
    })
    .superRefine((params, ctx) => {
      if (
        params.remindAfterMs !== undefined &&
        (params.deadlineMs === undefined || params.remindAfterMs >= params.deadlineMs)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['remindAfterMs'],
          message: '--remind-after needs an earlier time than --deadline.'
        })
      }
      if (
        params.deadlineMs !== undefined &&
        ((params.type !== 'question' && params.type !== 'handoff') ||
          !params.to ||
          (!parseOrcaSessionAddress(params.to) && !parseBotAddress(params.to)) ||
          params.on !== undefined ||
          params.onClient !== undefined ||
          params.chat === 'new' ||
          params.interrupt)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['deadlineMs'],
          message:
            '--deadline needs a question or handoff to an existing chat or bot on this computer.'
        })
      }
      if (isDispatchMutationMessageType(params.type) && params.to && isGroupAddress(params.to)) {
        // Lifecycle authority targets one coordinator; fanout would leak signals to unrelated terminals.
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: getLifecycleGroupRecipientError(params.type),
          path: ['to']
        })
      }
      if (params.interrupt) {
        const message = sendInterruptArgumentError(params)
        if (message) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: ['interrupt'] })
        }
      }
      if (params.forQuestion !== undefined) {
        if (isDispatchMutationMessageType(params.type)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `--for cannot be used with --type ${params.type}.`,
            path: ['forQuestion']
          })
        } else if (params.on !== undefined || params.onClient !== undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message:
              '--for targets a worker Dispatch (`--to dispatch:<id>`), not --on or --on-client peer mail.',
            path: ['forQuestion']
          })
        } else if (!params.to?.startsWith('dispatch:') || params.to.length <= 'dispatch:'.length) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: '--for requires --to dispatch:<id>.',
            path: ['forQuestion']
          })
        }
      }
      if (params.delivery === 'immediate') {
        const error = params.interrupt
          ? '--delivery immediate cannot be combined with --interrupt.'
          : isDispatchMutationMessageType(params.type)
            ? `--delivery immediate cannot be used with --type ${params.type}.`
            : params.on !== undefined || params.onClient !== undefined
              ? '--delivery immediate targets a local worker Dispatch (`--to dispatch:<id>`), not --on or --on-client peer mail.'
              : params.item !== undefined
                ? '--delivery immediate cannot be combined with --item.'
                : !params.to?.startsWith('dispatch:') || params.to.length <= 'dispatch:'.length
                  ? '--delivery immediate requires --to dispatch:<id>.'
                  : undefined
        if (error) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: error, path: ['delivery'] })
        }
      }
      // `--body "$(cat missing-file)"` expands to ''; completing the Task with it loses the report.
      if (params.type === 'worker_done' && params.body?.trim() === '') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: WORKER_DONE_BLANK_BODY_ERROR,
          path: ['body']
        })
      }
    })
    // Both names of a background-task wake are stored as Orca's one sender.
    .transform((params): typeof params => ({
      ...params,
      ...(params.from === undefined ? {} : { from: storedSenderName(params.from) }),
      ...(params.body === '' ? { body: undefined } : {})
    }))
)
