import { z } from 'zod'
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
      priority: z.enum(['normal', 'high', 'urgent']).optional(),
      threadId: OptionalString,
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
      /** With `to: dispatch:<id>` or `to: bot:<self> --chat <id|new>`, open request id(s) this send
       *  directs the recipient to answer (`--for <message id>`, repeatable on self-chat forwards). */
      forQuestion: z
        .union([z.string(), z.array(z.string()).max(30)])
        .transform((value) =>
          Array.isArray(value) ? value.map((entry) => entry.trim()) : value.trim()
        )
        .superRefine((value, ctx) => {
          if (
            (typeof value === 'string' && value.length === 0) ||
            (Array.isArray(value) &&
              (value.length === 0 || value.some((entry) => entry.length === 0)))
          ) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: SEND_FOR_QUESTION_EMPTY_ERROR })
          }
        })
        .optional(),
      /** Stop a busy worker's current turn (its chat interrupt or terminal Stop key) so this message delivers as its next turn. */
      interrupt: OptionalBoolean,
      /** Delivery mode: `queue` (default) queues when busy/held; `immediate` refuses busy, held, or settled workers. */
      delivery: z.enum(['queue', 'immediate']).optional(),
      waitForLifecycleSettlement: OptionalBoolean,
      devMode: OptionalBoolean
    })
    .superRefine((params, ctx) => {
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
        const toDispatch =
          params.to?.startsWith('dispatch:') === true && params.to.length > 'dispatch:'.length
        const toBotChat =
          params.to?.startsWith('bot:') === true &&
          params.to.length > 'bot:'.length &&
          params.chat !== undefined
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
              '--for targets a worker Dispatch (`--to dispatch:<id>`) or another chat of your own (`--to bot:<self> --chat <id|new>`), not --on or --on-client peer mail.',
            path: ['forQuestion']
          })
        } else if (!toDispatch && !toBotChat) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message:
              '--for requires --to dispatch:<id>. To forward a request to another chat of your own, pass --to bot:<self> --chat <id|new>.',
            path: ['forQuestion']
          })
        } else if (
          toDispatch &&
          Array.isArray(params.forQuestion) &&
          params.forQuestion.length > 1
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: '--to dispatch:<id> accepts only one --for <message_id>.',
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
