import { z } from 'zod'
import { EngineError, type Actor, type EngineContext, type Ticket } from '../contracts'
import { loadMergedConfig } from '../org-config'
import { routeTicket, type RouterConfig, type TicketType } from '../router'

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
            types: z.array(z.enum(['bugfix', 'feature'])).optional(),
            sizes: z.array(z.enum(['small', 'medium', 'large'])).optional(),
            workflow: z.string()
          })
        )
        .default([]),
      defaults: z
        .strictObject({ bugfix: z.string().optional(), feature: z.string().optional() })
        .optional()
    })
    .default({ rules: [] })
})

export type Routing = z.infer<typeof routingSchema>

const BUG_WORDS = /\b(bug|fix|crash|error|broken|regression|fails?|failing)\b/i

/** Tickets carry no type, so it is read from the words the author used. */
export const ticketType = (ticket: Pick<Ticket, 'title' | 'body'>): TicketType =>
  BUG_WORDS.test(`${ticket.title}\n${ticket.body}`) ? 'bugfix' : 'feature'

export type Routed = { kind: 'routed'; ticket: Ticket } | { kind: 'held'; reason: string }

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
      steps: workflow.steps.map((step) => ({ name: step.id, needsApproval: step.gate })),
      runner: { kind: 'any' },
      requiredSecrets: []
    })
  }
  const names = new Set(config.workflows.map((workflow) => workflow.name))
  const decision = routeTicket({ type: ticketType(ticket) }, routing.router as RouterConfig, {
    has: (name) => names.has(name)
  })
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
      return { kind: 'held', reason: ticket.reason }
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
