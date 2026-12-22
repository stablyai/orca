import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { EngineError, STEP_KINDS } from '../contracts'
import { nameSchema } from '../definitions'
import type { WorkflowRegistry } from '../router'
import { sharedPersonStep, stepProblem } from '../workflows'

const stepSchema = z
  .strictObject({
    id: nameSchema,
    kind: z.enum(STEP_KINDS).optional(),
    /** Required, except on a person step, which only the owner decides, and on a check. */
    role: nameSchema.optional(),
    gate: z.boolean().default(false),
    /** The earlier step to go back to when this one is rejected, reports FAIL or fails its check. */
    returnsTo: nameSchema.optional(),
    /** The agent has to end with a PASS or FAIL line. */
    verdict: z.literal(true).optional(),
    /** On a person step: only a merge on GitHub passes it, or the owner when there is nothing to merge. */
    passesOn: z.literal('merge').optional(),
    /** Skipped when the ticket had nothing to merge. */
    requires: z.literal('merge').optional()
  })
  .superRefine((step, issues) => {
    const { kind, role } = step
    if (kind === 'person' ? role && role !== 'owner' : kind !== 'check' && !role) {
      const message = kind === 'person' ? 'A person step can only be for the owner' : 'Required'
      issues.addIssue({ code: 'custom', path: ['role'], message })
    }
  })
export const workflowSchema = z.strictObject({
  name: nameSchema,
  steps: z
    .array(stepSchema)
    .min(1)
    .refine((steps) => !sharedPersonStep(steps.map(({ id, kind }) => ({ name: id, kind }))), {
      message: 'A person step needs an id no other step has'
    })
    .superRefine((steps, issues) => {
      const message = stepProblem(
        steps.map(({ id, gate, ...step }) => ({ name: id, needsApproval: gate, ...step }))
      )
      if (message) {
        issues.addIssue({ code: 'custom', message })
      }
    }),
  /** The role that triages this workflow's failed runs; false turns triage off. */
  triage: z.union([nameSchema, z.literal(false)]).optional()
})
export const rolePackSchema = z.strictObject({
  role: nameSchema,
  prompt: z.string().default(''),
  skills: z.array(nameSchema).default([]),
  knowledge: z.array(z.string()).default([]),
  model: z.string().optional(),
  tools: z.array(z.string()).default([]),
  environment: z.string().optional()
})

export type WorkflowDefinition = z.infer<typeof workflowSchema>
export type RolePack = z.infer<typeof rolePackSchema>
export type ConfigLayer = {
  workflows: WorkflowDefinition[]
  rolePacks: RolePack[]
}

const EMPTY: ConfigLayer = { workflows: [], rolePacks: [] }

function parseFile<T>(schema: z.ZodType<T>, file: string, source: string): T {
  let data: unknown
  try {
    data = parseYaml(source, { logLevel: 'error' })
  } catch {
    throw new EngineError('invalid', `${file} is not valid YAML`)
  }
  const result = schema.safeParse(data)
  if (!result.success) {
    throw new EngineError('invalid', `${file}: ${z.prettifyError(result.error)}`)
  }
  return result.data
}

async function yamlFiles(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir)
    return names.filter((name) => /\.ya?ml$/.test(name)).sort()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
}

async function readAll<T>(dir: string, schema: z.ZodType<T>): Promise<T[]> {
  const files = await yamlFiles(dir)
  return Promise.all(
    files.map(async (file) => parseFile(schema, file, await readFile(join(dir, file), 'utf8')))
  )
}

/** Reads `workflows/*.yaml` and `roles/*.yaml` from a git checkout; a missing folder is an empty layer. */
export async function loadConfigLayer(root: string): Promise<ConfigLayer> {
  const [workflows, rolePacks] = await Promise.all([
    readAll(join(root, 'workflows'), workflowSchema),
    readAll(join(root, 'roles'), rolePackSchema)
  ])
  return { ...EMPTY, workflows, rolePacks }
}

function mergeWorkflow(base: WorkflowDefinition, over: WorkflowDefinition): WorkflowDefinition {
  const kept = new Map(over.steps.map((step) => [step.id, step]))
  for (const gate of base.steps.filter((step) => step.gate && step.kind !== 'person')) {
    const over = kept.get(gate.id)
    if (!over?.gate && over?.kind !== 'person') {
      throw new EngineError('invalid', `Workflow ${base.name} cannot drop the ${gate.id} gate`)
    }
  }
  requireSameMerge(base, over)
  for (const [index, step] of base.steps.entries()) {
    if (step.kind === 'person' || step.kind === 'check') {
      requireWaitingStep(base, over, index, step.kind)
    }
    if (step.returnsTo || step.verdict) {
      requireReturn(base, over, index)
    }
  }
  return over
}

/** No step starts to pass on, or to depend on, the merge, or stops doing so. */
function requireSameMerge(base: WorkflowDefinition, over: WorkflowDefinition): void {
  const refuse = (problem: string): never => {
    throw new EngineError('invalid', `Workflow ${base.name} cannot ${problem}`)
  }
  for (const { id, passesOn, requires } of base.steps) {
    const step = over.steps.find((other) => other.id === id)
    if (step && (step.passesOn !== passesOn || step.requires !== requires)) {
      refuse(`change whether ${id} passes on or requires the merge`)
    }
  }
  // A merge takes a ticket past every step before the merge step, so past their approvals too.
  const merge = over.steps.findIndex((step) => step.passesOn)
  const added = over.steps[merge]
  if (added && !base.steps.some(({ id }) => id === added.id)) {
    const gates = base.steps.filter((step) => step.kind === 'person' || step.gate)
    const passed = over.steps.slice(0, merge).find(({ id }) => gates.some((gate) => gate.id === id))
    if (passed) {
      refuse(`add ${added.id}, which passes on the merge, after the approval ${passed.id}`)
    }
  }
}

/** The step stays the owner's or GitHub's, with the same other steps before and after it. */
function requireWaitingStep(
  base: WorkflowDefinition,
  over: WorkflowDefinition,
  index: number,
  kind: 'person' | 'check'
): void {
  const { id } = base.steps[index]
  const refuse = (problem: string): never => {
    throw new EngineError('invalid', `Workflow ${base.name} cannot ${problem}`)
  }
  const at = over.steps.findIndex((step) => step.id === id)
  if (at === -1) {
    refuse(`drop the ${kind} step ${id}`)
  }
  if (over.steps[at].kind !== kind) {
    const other = over.steps[at].kind ?? 'agent'
    refuse(`turn the ${kind} step ${id} into ${other === 'agent' ? 'an' : 'a'} ${other} step`)
  }
  const agents = (steps: WorkflowDefinition['steps']) =>
    steps.filter((step) => step.kind !== 'person').map((step) => step.id)
  const after = agents(base.steps.slice(index + 1))
  const early = agents(over.steps.slice(0, at)).find((step) => after.includes(step))
  if (early) {
    refuse(`move ${early} ahead of the ${kind} step ${id}`)
  }
  const before = agents(base.steps.slice(0, index))
  const late = agents(over.steps.slice(at + 1)).find((step) => before.includes(step))
  if (late) {
    refuse(`move the ${kind} step ${id} ahead of ${late}`)
  }
}

/** The step keeps its verdict and its way back, and both ends keep their place. */
function requireReturn(base: WorkflowDefinition, over: WorkflowDefinition, index: number): void {
  const { id, returnsTo, verdict } = base.steps[index]
  const refuse = (problem: string): never => {
    throw new EngineError('invalid', `Workflow ${base.name} cannot ${problem}`)
  }
  const step = over.steps.find((other) => other.id === id)
  if (!step) {
    return refuse(`drop the step ${id}`)
  }
  if (verdict && !step.verdict) {
    refuse(`drop the verdict of ${id}`)
  }
  if (!returnsTo) {
    return
  }
  if (step.returnsTo !== returnsTo) {
    refuse(`drop or change the return from ${id} to ${returnsTo}`)
  }
  for (const end of [id, returnsTo]) {
    const sides = ({ steps }: WorkflowDefinition) => {
      const at = steps.findIndex((other) => other.id === end)
      return [steps.slice(0, at), steps.slice(at + 1)].map((side) => side.map((other) => other.id))
    }
    const [before, after] = sides(base)
    const [nowBefore, nowAfter] = sides(over)
    const moved =
      nowBefore.find((other) => after.includes(other)) ??
      nowAfter.find((other) => before.includes(other))
    if (moved) {
      refuse(`move ${end} past ${moved}`)
    }
  }
}

function mergeRolePack(base: RolePack, over: RolePack): RolePack {
  const union = (a: string[], b: string[]): string[] => [...new Set([...a, ...b])]
  return {
    ...base,
    ...over,
    prompt: over.prompt || base.prompt,
    skills: union(base.skills, over.skills),
    knowledge: union(base.knowledge, over.knowledge),
    tools: union(base.tools, over.tools),
    model: over.model ?? base.model,
    environment: over.environment ?? base.environment
  }
}

function mergeBy<T>(
  base: T[],
  over: T[],
  key: (item: T) => string,
  combine: (base: T, over: T) => T
): T[] {
  const merged = new Map(base.map((item) => [key(item), item]))
  for (const item of over) {
    const existing = merged.get(key(item))
    merged.set(key(item), existing ? combine(existing, item) : item)
  }
  return [...merged.values()]
}

/** Layers apply in order (org, repo, personal); a later layer may add or change steps but never drop or weaken an earlier gate. */
export function mergeConfigLayers(...layers: ConfigLayer[]): ConfigLayer {
  return layers.reduce(
    (base, over) => ({
      workflows: mergeBy(base.workflows, over.workflows, (w) => w.name, mergeWorkflow),
      rolePacks: mergeBy(base.rolePacks, over.rolePacks, (r) => r.role, mergeRolePack)
    }),
    EMPTY
  )
}

export async function loadMergedConfig(roots: {
  org: string
  repo?: string
  personal?: string
}): Promise<ConfigLayer> {
  const dirs = [roots.org, roots.repo, roots.personal].filter((dir): dir is string => !!dir)
  const config = mergeConfigLayers(...(await Promise.all(dirs.map(loadConfigLayer))))
  requireRolePacks(config)
  return config
}

/** Checked after the merge: a role pack may come from another layer than the workflow. */
function requireRolePacks({ workflows, rolePacks }: ConfigLayer): void {
  const known = new Set(rolePacks.map((pack) => pack.role))
  for (const { name, steps } of workflows) {
    const step = steps.find(({ kind, role }) => kind !== 'person' && role && !known.has(role))
    if (step) {
      throw new EngineError(
        'invalid',
        `Workflow ${name}: step ${step.id} names the role ${step.role}, which has no role pack`
      )
    }
  }
}

/** The router's view of a loaded config: only workflows the loader accepted can be routed to. */
export function workflowRegistry(config: ConfigLayer): WorkflowRegistry {
  const names = new Set(config.workflows.map((workflow) => workflow.name))
  return { has: (name) => names.has(name) }
}
