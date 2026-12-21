import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { EngineError } from '../contracts'
import { nameSchema } from '../definitions'
import type { WorkflowRegistry } from '../router'

const stepSchema = z.strictObject({
  id: nameSchema,
  role: nameSchema,
  gate: z.boolean().default(false)
})
export const workflowSchema = z.strictObject({
  name: nameSchema,
  steps: z.array(stepSchema).min(1),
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
  for (const gate of base.steps.filter((step) => step.gate)) {
    if (!kept.get(gate.id)?.gate) {
      throw new EngineError('invalid', `Workflow ${base.name} cannot drop the ${gate.id} gate`)
    }
  }
  return over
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

/** Layers apply in order (org, repo, personal); a later layer may add or change steps but never drop an earlier gate. */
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
  return mergeConfigLayers(...(await Promise.all(dirs.map(loadConfigLayer))))
}

/** The router's view of a loaded config: only workflows the loader accepted can be routed to. */
export function workflowRegistry(config: ConfigLayer): WorkflowRegistry {
  const names = new Set(config.workflows.map((workflow) => workflow.name))
  return { has: (name) => names.has(name) }
}
