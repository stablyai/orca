import { isDeepStrictEqual } from 'node:util'
import {
  EngineError,
  type Actor,
  type EngineContext,
  type Workflow,
  type WorkflowStep
} from '../contracts'
import {
  loadMergedConfig,
  roleInstructions,
  type ConfigLayer,
  type WorkflowDefinition
} from '../org-config'
import type { Routing } from './routing'

function storedStep(
  {
    id,
    kind,
    role,
    gate,
    returnsTo,
    verdict,
    passesOn,
    requires,
    reviewer
  }: WorkflowDefinition['steps'][number],
  rolePacks: ConfigLayer['rolePacks']
): WorkflowStep {
  const back = { ...(returnsTo ? { returnsTo } : {}), ...(requires ? { requires } : {}) }
  if (kind === 'person') {
    const passes = passesOn ? { passesOn } : {}
    return { name: id, needsApproval: true, kind, role: 'owner', ...passes, ...back }
  }
  const pack = rolePacks.find((candidate) => candidate.role === role)
  const instructions = pack && roleInstructions(pack)
  return {
    name: id,
    needsApproval: gate,
    ...(kind ? { kind } : {}),
    ...(role ? { role } : {}),
    ...(instructions ? { instructions } : {}),
    ...(verdict ? { verdict } : {}),
    ...(reviewer ? { reviewer } : {}),
    ...back
  }
}

/** Saves the workflows whose files changed. The files say nothing of runner rules or secrets, so those stay. */
export async function saveChangedWorkflows(
  context: EngineContext,
  actor: Actor,
  { orgConfig }: Routing
): Promise<ConfigLayer> {
  const config = await loadMergedConfig(orgConfig)
  const saved = new Map<string, Workflow>()
  for (const workflow of await context.workflows.list(actor)) {
    saved.set(workflow.name, workflow)
  }
  for (const { name, steps: defined } of config.workflows) {
    const steps = defined.map((step) => storedStep(step, config.rolePacks))
    const before = saved.get(name)
    if (!before || !isDeepStrictEqual(before.steps, steps)) {
      await context.workflows.save(actor, {
        name,
        steps,
        runner: before?.runner ?? { kind: 'any' },
        requiredSecrets: before?.requiredSecrets ?? []
      })
    }
  }
  return config
}

/** For the start of the engine, which must not fail on a broken file. */
export async function loadWorkflowFiles(
  context: EngineContext,
  actor: Actor,
  routing: Routing | undefined
): Promise<void> {
  if (routing) {
    await saveChangedWorkflows(context, actor, routing).catch((error: unknown) => {
      console.error('[dispatcher] could not load the workflow files', error)
    })
  }
}

/** Before a ticket that names its workflow starts; returns why it may not. */
export async function staleWorkflow(
  context: EngineContext,
  actor: Actor,
  routing: Routing
): Promise<string | null> {
  try {
    await saveChangedWorkflows(context, actor, routing)
    return null
  } catch (error) {
    if (error instanceof EngineError && error.code === 'invalid') {
      return error.message
    }
    // A member's login may not change the organisation's workflows, so it runs the saved ones.
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'forbidden' || error.code === '42501')
    ) {
      return null
    }
    throw error
  }
}
