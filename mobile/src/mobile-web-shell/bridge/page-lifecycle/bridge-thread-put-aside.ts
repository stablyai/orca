import * as z from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../src/shared/execution-host/execution-host'
import { BRIDGE_MAX_ROUTE_HREF_CHARS } from '../protocol/bridge-caps'

/** This shell shows, with its Undo, what a session page put away before it went back to the app. */
export const BRIDGE_THREAD_PUT_ASIDE_GRANT = 'threadPutAside'
export const BRIDGE_THREAD_PUT_ASIDE_NOTIFY = 'threadPutAside'

// A thread's id holds its workspace's path.
const text = z.string().min(1).max(BRIDGE_MAX_ROUTE_HREF_CHARS)

/** A thread snoozed or marked done from its own screen: the words for it, and what Undo sends. */
export const ThreadPutAsideSchema = z.object({
  id: text,
  executionHost: z
    .union([
      z.literal(LOCAL_EXECUTION_HOST_ID),
      z.templateLiteral(['ssh:', z.string()]),
      z.templateLiteral(['runtime:', z.string()])
    ])
    .optional(),
  message: text,
  expect: text,
  /** Its tab closed too, so Undo opens it again. */
  closed: z.boolean(),
  before: z.object({
    state: z.enum(['open', 'closed', 'done', 'snoozed', 'woke']),
    until: z.number().optional(),
    doneAt: z.number().optional()
  })
})
export type ThreadPutAside = z.infer<typeof ThreadPutAsideSchema>

/** The same once the app knows which computer it is on, and when. */
export const ThreadPutAsideNoticeSchema = ThreadPutAsideSchema.extend({
  hostId: text,
  at: z.number()
})
export type ThreadPutAsideNotice = z.infer<typeof ThreadPutAsideNoticeSchema>

export const BRIDGE_THREAD_PUT_ASIDE_NOTIFY_FIELDS = {
  type: z.literal('notify'),
  name: z.literal(BRIDGE_THREAD_PUT_ASIDE_NOTIFY),
  thread: ThreadPutAsideSchema
} as const
