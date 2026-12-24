import { readdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { EngineError } from '../contracts'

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

/** Every YAML file in one folder of a config checkout; a missing folder has none. */
export async function readFolder<T>(
  root: string,
  folder: string,
  schema: z.ZodType<T>
): Promise<T[]> {
  const dir = join(root, folder)
  const files = await yamlFiles(dir)
  return Promise.all(
    files.map(async (file) => parseFile(schema, file, await readFile(join(dir, file), 'utf8')))
  )
}

/** A Markdown file in the layer's `rules/` folder, such as `common.md`. */
export const ruleFileSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*\.md$/, 'Name a .md file in the rules/ folder')

export type RoleRule = { file: string; text: string }

// The rules travel in the agent's launch command, which every system limits.
const MAX_RULES_BYTES = 64 * 1024

async function readRule(root: string, role: string, file: string): Promise<RoleRule> {
  const path = join(root, 'rules', file)
  let text: string
  try {
    // A repo's own layer is written by its contributors, so a link may not reach outside it.
    const inside = relative(await realpath(root), await realpath(path))
    if (inside.startsWith('..') || isAbsolute(inside)) {
      throw new EngineError(
        'invalid',
        `Role ${role}: rules/${file} links outside the config folder`
      )
    }
    text = (await readFile(path, 'utf8')).trim()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new EngineError('invalid', `Role ${role} names rules/${file}, which does not exist`)
    }
    throw error
  }
  if (!text) {
    throw new EngineError('invalid', `Role ${role}: rules/${file} is empty`)
  }
  return { file, text }
}

export const readRules = (root: string, role: string, files: string[]): Promise<RoleRule[]> =>
  Promise.all([...new Set(files)].map((file) => readRule(root, role, file)))

/** What the agent is told: the role's prompt, then the full text of its rules. */
export function roleInstructions(pack: {
  role: string
  prompt: string
  rules: readonly RoleRule[]
}): string {
  const rules = pack.rules.map(({ file, text }) => `Rules (${file}):\n\n${text}`)
  if (Buffer.byteLength(rules.join('\n\n')) > MAX_RULES_BYTES) {
    throw new EngineError('invalid', `The rules of the role ${pack.role} are longer than 64 KB`)
  }
  return rules.length ? [pack.prompt.trim(), ...rules].filter(Boolean).join('\n\n') : pack.prompt
}
