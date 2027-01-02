import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { OptionalString } from '#shared/rpc-contract/rpc-param-primitives'
import { ORCHESTRATION_PROGRESS_NOTE_MAX } from '#shared/rpc-contract/orchestration/orchestration-params'

const TASK_STATUSES = ['pending', 'ready', 'dispatched', 'completed', 'failed', 'blocked'] as const

export const TaskUpdateParams = lazyZodSchema(() =>
  z
    .object({
      id: OptionalString,
      status: z
        .enum(TASK_STATUSES, {
          error: `Invalid --status; expected one of: ${TASK_STATUSES.join(', ')}`
        })
        .optional(),
      /** A JSON array of task IDs, as `task-create --deps`; replaces the Task's deps. */
      deps: OptionalString,
      result: OptionalString,
      note: z
        .string()
        .trim()
        .min(1, '--note cannot be empty.')
        .max(
          ORCHESTRATION_PROGRESS_NOTE_MAX,
          `Progress note must be at most ${ORCHESTRATION_PROGRESS_NOTE_MAX} characters.`
        )
        .optional(),
      run: OptionalString,
      callerTerminalHandle: OptionalString,
      senderPaneKey: OptionalString
    })
    .superRefine((params, ctx) => {
      const editsTask = params.status !== undefined || params.deps !== undefined
      const hasNote = params.note !== undefined
      if (!editsTask && !hasNote) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Choose --status, --deps or --note.' })
        return
      }
      if (hasNote && editsTask) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            '--note is for passive worker updates and cannot be combined with --status or --deps.'
        })
        return
      }
      if (editsTask && !params.id) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Missing --id' })
      }
      if (params.result !== undefined && params.status === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '--result requires --status.' })
      }
    })
)
