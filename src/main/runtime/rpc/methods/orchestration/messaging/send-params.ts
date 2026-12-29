import { z } from 'zod'
import { botHandoffLaunchRouteError } from '#shared/orchestration/bot-handoff-launch-options'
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

const launchChoice = (flag: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `Missing --${flag}`)
    .max(max)
    .regex(/^[^\p{Cc}]+$/u, `Invalid --${flag}`)
    .optional()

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
      model: launchChoice('model', 256),
      effort: launchChoice('effort', 64),
      /** With `to: bot:<name>`, an item number: the mail lands in the chat that owns it. With
       *  `to: dispatch:<id>` of a finished worker, its follow-up is for that item, as `worker-start --item`. */
      item: z.unknown().optional(),
      /** With `item`: files on this computer, sent with the mail into the item's chat. */
      files: z.array(z.string().min(1).max(4096)).max(30).optional(),
      // A paired server: this Orca carries the mail there and the replies back (`send --on`).
      on: z.unknown().optional(),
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
      const launchError = botHandoffLaunchRouteError(params)
      if (launchError) {
        ctx.addIssue({
          code: 'custom',
          message: launchError,
          path: [params.model === undefined ? 'effort' : 'model']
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
      const on = OptionalString.parse(params.on)
      const item = OptionalString.parse(params.item)
      if (params.interrupt) {
        const message = sendInterruptArgumentError({ ...params, on })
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
        } else if (on !== undefined || params.onClient !== undefined) {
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
            : on !== undefined || params.onClient !== undefined
              ? '--delivery immediate targets a local worker Dispatch (`--to dispatch:<id>`), not --on or --on-client peer mail.'
              : item !== undefined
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
    .transform(({ item, on, ...params }) => {
      const itemNumber = OptionalString.parse(item)
      const server = OptionalString.parse(on)
      return {
        ...params,
        ...(itemNumber === undefined ? {} : { item: itemNumber }),
        ...(server === undefined ? {} : { on: server }),
        ...(params.from === undefined ? {} : { from: storedSenderName(params.from) }),
        ...(params.body === '' ? { body: undefined } : {})
      }
    })
)
