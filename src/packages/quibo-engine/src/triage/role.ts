import { z } from 'zod'
import type { EngineContext } from '../contracts'
import { routingSchema } from '../dispatcher/routing'
import { loadMergedConfig, roleInstructions } from '../org-config'

export const TRIAGE_ROLE = 'triage'

export const DEFAULT_GUIDANCE = `Read the failure, the run's events and the terminal output.
Retry with a fix only when you can name a concrete change the next run should make.
Requeue only when the failure looks transient (network, a flaky tool, a lost process).
Otherwise diagnose: say what broke and what a person must decide.`

export type TriageRole = { guidance: string; model?: string }

/**
 * The org's `triage` role from its config repo (a workflow may name another, or turn triage
 * off with `triage: false`), then its `triage` agent definition, then the built-in guidance.
 * Null when the workflow turns triage off.
 */
export async function triageRole(
  context: EngineContext,
  workflowName: string | null
): Promise<TriageRole | null> {
  let name = TRIAGE_ROLE
  const routing = z.object({ routing: routingSchema }).safeParse(context.config.options.dispatcher)
  if (routing.success) {
    // A broken config repo already holds the dispatcher; triage still runs with the defaults.
    const config = await loadMergedConfig(routing.data.routing.orgConfig).catch(() => null)
    const workflow = config?.workflows.find((candidate) => candidate.name === workflowName)
    if (workflow?.triage === false) {
      return null
    }
    name = workflow?.triage ?? TRIAGE_ROLE
    const pack = config?.rolePacks.find((candidate) => candidate.role === name)
    const guidance = pack && roleInstructions(pack)
    if (guidance) {
      return { guidance, model: pack.model }
    }
  }
  const definitions = await context.definitions?.enabled().catch(() => [])
  const agent = definitions?.find(
    (definition) => definition.kind === 'agent' && definition.name === name
  )
  return { guidance: agent?.content ?? DEFAULT_GUIDANCE }
}
