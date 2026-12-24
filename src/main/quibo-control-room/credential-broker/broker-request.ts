import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const TITLE = lazyZodSchema(() => z.string().trim().min(1).max(300))
// GitHub refuses longer bodies.
const BODY = lazyZodSchema(() => z.string().max(65_536))

const OperationSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('push') }),
    z.object({ kind: z.literal('pr-open'), title: TITLE, body: BODY }),
    z.object({ kind: z.literal('pr-view') }),
    z.object({ kind: z.literal('pr-edit'), title: TITLE.optional(), body: BODY.optional() }),
    z.object({ kind: z.literal('pr-comment'), body: BODY.min(1) }),
    z.object({ kind: z.literal('pr-checks') }),
    z.object({ kind: z.literal('issue-view'), number: z.number().int().positive() }),
    z.object({
      kind: z.literal('thread-answer'),
      thread: z.string().regex(/^[\w=-]{1,200}$/),
      author: z.string().min(1),
      body: BODY.min(1)
    }),
    z.object({ kind: z.literal('fetch'), branch: z.string() }),
    z.object({ kind: z.literal('gh-read'), args: z.array(z.string()).min(1).max(40) }),
    z.object({
      kind: z.literal('launch'),
      worktreeId: z.string().min(1),
      agent: z.string().min(1),
      prompt: z.string(),
      env: z.record(z.string(), z.string()),
      scripts: z.object({ posix: z.string(), powershell: z.string() })
    }),
    z.object({ kind: z.literal('check'), nonce: z.string(), repositories: z.array(z.string()) })
  ])
)

/** What an engine answers when it is asked what one of its broker calls stands for. */
export const BrokerRequestSchema = lazyZodSchema(() =>
  z.object({
    by: z.enum(['agent', 'engine']),
    /** For the audit line only. */
    who: z.string(),
    /** A folder on this computer, or a GitHub address. */
    repository: z.string().nullable(),
    workspacePath: z.string().nullable(),
    remote: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/),
    branch: z.string().nullable(),
    base: z.string(),
    operation: OperationSchema
  })
)

export type BrokerRequest = z.infer<typeof BrokerRequestSchema>
export type BrokerOperation = BrokerRequest['operation']

/** `refused`: Quibo said no, or could not begin. Otherwise git or GitHub said no. */
export type BrokerAnswer = { ok: boolean; refused?: true; output: string }

/** Its message is written here, so it never quotes anything that was read. */
export class BrokerRefusal extends Error {}

const AGENT_OPERATIONS: ReadonlySet<BrokerOperation['kind']> = new Set([
  'push',
  'pr-open',
  'pr-view',
  'pr-edit',
  'pr-comment',
  'pr-checks',
  'issue-view'
])

export const mayAgentAsk = (kind: BrokerOperation['kind']): boolean => AGENT_OPERATIONS.has(kind)
