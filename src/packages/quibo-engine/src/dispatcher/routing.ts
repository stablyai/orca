import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type EngineContext,
  type Ticket,
  type WorkflowStep
} from '../contracts'
import {
  loadMergedConfig,
  workflowRegistry,
  type ConfigLayer,
  type WorkflowDefinition
} from '../org-config'
import {
  routeTicket,
  TICKET_SIZES,
  TICKET_TYPES,
  type RouteInput,
  type TicketSize,
  type TicketType
} from '../router'

export const routingSchema = z.strictObject({
  orgConfig: z.strictObject({
    org: z.string(),
    repo: z.string().optional(),
    personal: z.string().optional()
  }),
  router: z
    .strictObject({
      rules: z
        .array(
          z.strictObject({
            layer: z.enum(['personal', 'repo', 'org']),
            types: z.array(z.enum(TICKET_TYPES)).optional(),
            sizes: z.array(z.enum(['small', 'medium', 'large'])).optional(),
            workflow: z.string()
          })
        )
        .default([]),
      defaults: z
        .strictObject({
          bugfix: z.string().optional(),
          feature: z.string().optional(),
          chore: z.string().optional()
        })
        .optional()
    })
    .default({ rules: [] })
})

export type Routing = z.infer<typeof routingSchema>

const BUG_WORDS = /\b(bug|fix|crash|error|broken|regression|fails?|failing)\b/i

const field = <T extends string>(
  text: string,
  key: string,
  allowed: readonly T[]
): T | undefined => {
  const value = new RegExp(`^\\s*${key}\\s*:\\s*([a-z]+)\\s*$`, 'im').exec(text)?.[1]?.toLowerCase()
  return allowed.find((item) => item === value)
}

/** Tickets carry no type or size columns: an explicit `Type:`/`Size:` line wins, else type comes from the author's words. Those never mean chore. */
export function ticketRoute(ticket: Pick<Ticket, 'title' | 'body'>): RouteInput {
  const text = `${ticket.title}\n${ticket.body}`
  const type: TicketType =
    field(text, 'type', TICKET_TYPES) ?? (BUG_WORDS.test(text) ? 'bugfix' : 'feature')
  const size: TicketSize | undefined = field(text, 'size', TICKET_SIZES)
  return size ? { type, size } : { type }
}

export type Routed = { kind: 'routed'; ticket: Ticket } | { kind: 'held'; reason: string }

function storedStep(
  {
    id,
    kind,
    role,
    gate,
    returnsTo,
    verdict,
    passesOn,
    requires
  }: WorkflowDefinition['steps'][number],
  rolePacks: ConfigLayer['rolePacks']
): WorkflowStep {
  const back = { ...(returnsTo ? { returnsTo } : {}), ...(requires ? { requires } : {}) }
  if (kind === 'person') {
    const passes = passesOn ? { passesOn } : {}
    return { name: id, needsApproval: true, kind, role: 'owner', ...passes, ...back }
  }
  const instructions = rolePacks.find((pack) => pack.role === role)?.prompt
  return {
    name: id,
    needsApproval: gate,
    ...(kind ? { kind } : {}),
    ...(role ? { role } : {}),
    ...(instructions ? { instructions } : {}),
    ...(verdict ? { verdict } : {}),
    ...back
  }
}

/** Loads the org config into the workflow store, then gives a workflowless ticket its workflow. */
async function route(
  context: EngineContext,
  actor: Actor,
  ticket: Ticket,
  routing: Routing
): Promise<Routed> {
  const config = await loadMergedConfig(routing.orgConfig)
  for (const workflow of config.workflows) {
    await context.workflows.save(actor, {
      name: workflow.name,
      steps: workflow.steps.map((step) => storedStep(step, config.rolePacks)),
      runner: { kind: 'any' },
      requiredSecrets: []
    })
  }
  const decision = routeTicket(ticketRoute(ticket), routing.router, workflowRegistry(config))
  if (decision.kind === 'unroutable') {
    return { kind: 'held', reason: decision.reason }
  }
  try {
    const routed = await context.tickets.update(actor, ticket.id, ticket.version, {
      workflowName: decision.workflow
    })
    return { kind: 'routed', ticket: routed }
  } catch (error) {
    if (error instanceof EngineError && error.code === 'stale-version') {
      return { kind: 'held', reason: ticket.reason ?? 'ticket changed while routing' }
    }
    throw error
  }
}

export const routeWorkflowless = (
  context: EngineContext,
  actor: Actor,
  ticket: Ticket,
  routing: Routing
): Promise<Routed> =>
  route(context, actor, ticket, routing).catch((error: unknown) => {
    if (error instanceof EngineError && error.code === 'invalid') {
      return { kind: 'held' as const, reason: error.message }
    }
    throw error
  })
