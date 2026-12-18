import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'

export const HUB_FILE = 'workspace.json'
export const HUB_LOCAL_FILE = 'workspace.local.json'

const text = z.string().trim().min(1)

// A reference, never the DSN itself: workspace.json is committed.
const dsnRef = z.union([
  z.strictObject({ env: text }),
  z.strictObject({ keychain: z.strictObject({ service: text, account: text.optional() }) }),
  z.strictObject({ envFile: text, key: text })
])

const mcpEndpoint = z.discriminatedUnion('transport', [
  z.strictObject({
    transport: z.literal('stdio'),
    command: text,
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({})
  }),
  z.strictObject({ transport: z.literal('http'), url: z.url({ protocol: /^https?$/ }) })
])

// Loose so keys owned by other tools sharing the hub file survive.
const hubSchema = z.looseObject({
  engine: text.optional(),
  repos: z.record(z.string(), z.looseObject({ path: text.optional() })).default({}),
  postgres: z.strictObject({ dsn: dsnRef }).optional(),
  mcp: mcpEndpoint.optional(),
  host: z.looseObject({ adapter: z.enum(['herdr', 'orca']) }).optional()
})

export type HubConfig = z.infer<typeof hubSchema> & { root: string }
export type DsnRef = z.infer<typeof dsnRef>
export type McpEndpoint = z.infer<typeof mcpEndpoint>

export class HubConfigError extends Error {
  override name = 'HubConfigError'
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Objects merge, anything else is replaced, null removes the key. */
export function mergeHubConfig(base: unknown, local: unknown): unknown {
  if (!isObject(local)) {
    return local
  }
  const merged = new Map(Object.entries(isObject(base) ? base : {}))
  for (const [key, value] of Object.entries(local)) {
    if (value === null) {
      merged.delete(key)
    } else {
      merged.set(key, mergeHubConfig(merged.get(key), value))
    }
  }
  // fromEntries defines own properties, so a "__proto__" key cannot swap the prototype.
  return Object.fromEntries(merged)
}

function resolveHubPath(root: string, path: string): string {
  if (path === '~' || path.startsWith('~/') || path.startsWith('~\\')) {
    return join(homedir(), path.slice(1))
  }
  return resolve(root, path)
}

export function parseHubConfig(root: string, base: unknown, local: unknown = {}): HubConfig {
  if (!isObject(base) || !isObject(local)) {
    throw new HubConfigError(`${HUB_FILE} and ${HUB_LOCAL_FILE} must hold a JSON object`)
  }
  const parsed = hubSchema.safeParse(mergeHubConfig(base, local))
  if (!parsed.success) {
    throw new HubConfigError(`Invalid hub config in ${root}:\n${z.prettifyError(parsed.error)}`)
  }
  const { engine, repos, postgres } = parsed.data
  return {
    ...parsed.data,
    root,
    engine: engine === undefined ? undefined : resolveHubPath(root, engine),
    repos: Object.fromEntries(
      Object.entries(repos).map(([name, repo]) => [
        name,
        repo.path === undefined ? repo : { ...repo, path: resolveHubPath(root, repo.path) }
      ])
    ),
    postgres:
      postgres && 'envFile' in postgres.dsn
        ? { dsn: { ...postgres.dsn, envFile: resolveHubPath(root, postgres.dsn.envFile) } }
        : postgres
  }
}

function readJson(path: string): unknown {
  const source = readFileSync(path, 'utf8')
  try {
    return JSON.parse(source)
  } catch {
    // The parser message quotes file content, which may hold secrets.
    throw new HubConfigError(`${path} is not valid JSON`)
  }
}

export function loadHubConfig(root: string): HubConfig {
  const base = readJson(join(root, HUB_FILE))
  let local: unknown
  try {
    local = readJson(join(root, HUB_LOCAL_FILE))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }
  return parseHubConfig(root, base, local)
}
