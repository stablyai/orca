import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { localFileSystem, readProjectFiles, type ProjectFileSystem } from './project-files'
import { redactSecrets } from '../redaction'
import { sanitizeMcpServer, type McpServer } from './redaction'

const patterns = z.array(z.string().trim().min(1)).max(20)

/** The optional `agents` key of the hub file. */
export const agentPathsSchema = z.looseObject({
  definitions: patterns.optional(),
  skills: patterns.optional(),
  mcp: patterns.optional()
})

export type AgentPaths = z.infer<typeof agentPathsSchema>

export const DEFAULT_PATHS = {
  definitions: ['.claude/agents/*.md'],
  skills: ['.claude/skills/*/SKILL.md'],
  mcp: ['.mcp.json']
}
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md']

export type AgentSkill = { name: string; description: string; path: string }

export type AgentDefinition = {
  name: string
  path: string
  description: string
  model: string | null
  /** Null means the agent inherits every tool. */
  tools: string[] | null
  /** A null path means the name matches no skill in the project. */
  skills: { name: string; path: string | null }[]
  /** Null means the agent inherits every server; a null server was not found. */
  mcpServers: { name: string; server: McpServer | null }[] | null
  prompt: string
}

export type AgentDefinitions = {
  agents: AgentDefinition[]
  skills: AgentSkill[]
  mcpServers: (McpServer & { path: string })[]
  instructions: string[]
  problems: { path: string; message: string }[]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? redactSecrets(value.trim()) : ''
}

/** Accepts a YAML list or a comma-separated string; absent is null. */
function names(value: unknown): string[] | null {
  if (value === undefined || value === null) {
    return null
  }
  return (Array.isArray(value) ? value : String(value).split(',')).map(text).filter(Boolean)
}

/** Null when the frontmatter cannot be read; the parser error would quote the file. */
export function splitDefinition(
  source: string
): { meta: Record<string, unknown>; body: string } | null {
  const content = source.replace(/^\uFEFF/, '')
  if (!/^---\r?\n/.test(content)) {
    return { meta: {}, body: content }
  }
  const match = /^---\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(content)
  if (!match) {
    return null
  }
  try {
    const meta: unknown = parseYaml(match[1], { logLevel: 'error' }) ?? {}
    return isObject(meta) ? { meta, body: content.slice(match[0].length) } : null
  } catch {
    return null
  }
}

/** A name list, or a map (alone or inside the list) that defines servers inline. */
function agentServers(
  value: unknown,
  project: readonly McpServer[]
): AgentDefinition['mcpServers'] {
  if (value === undefined || value === null) {
    return null
  }
  const entries = Array.isArray(value)
    ? value
    : isObject(value)
      ? [value]
      : String(value).split(',')
  return entries.flatMap((entry) => {
    if (isObject(entry)) {
      return Object.entries(entry).map(([name, config]) => {
        const server = sanitizeMcpServer(name, config)
        return { name: server.name, server }
      })
    }
    const name = text(entry)
    return name ? [{ name, server: project.find((server) => server.name === name) ?? null }] : []
  })
}

export async function readAgentDefinitions({
  root,
  paths = {},
  fs = localFileSystem
}: {
  root: string
  paths?: AgentPaths
  fs?: ProjectFileSystem
}): Promise<AgentDefinitions> {
  const result: AgentDefinitions = {
    agents: [],
    skills: [],
    mcpServers: [],
    instructions: [],
    problems: []
  }
  async function load(found: readonly string[], extensions: readonly string[]) {
    const files = await readProjectFiles(fs, root, found, extensions)
    return files.flatMap(({ path, content, problem }) => {
      if (content === undefined) {
        result.problems.push({ path, message: problem })
        return []
      }
      return [{ path, content }]
    })
  }
  const fail = (path: string, message: string): void => {
    result.problems.push({ path, message })
  }

  for (const { path, content } of await load(paths.mcp ?? DEFAULT_PATHS.mcp, ['.json'])) {
    let servers: unknown
    try {
      const parsed: unknown = JSON.parse(content)
      servers = isObject(parsed) ? parsed.mcpServers : undefined
    } catch {
      fail(path, 'Not valid JSON')
      continue
    }
    if (!isObject(servers)) {
      fail(path, 'No "mcpServers" object')
      continue
    }
    for (const [name, config] of Object.entries(servers)) {
      result.mcpServers.push({ ...sanitizeMcpServer(name, config), path })
    }
  }

  for (const { path, content } of await load(paths.skills ?? DEFAULT_PATHS.skills, ['.md'])) {
    const parsed = splitDefinition(content)
    if (!parsed) {
      fail(path, 'Invalid frontmatter')
      continue
    }
    const folder = path.split('/').at(-2) ?? path
    result.skills.push({
      name: text(parsed.meta.name) || folder,
      description: text(parsed.meta.description),
      path
    })
  }

  const definitions = paths.definitions ?? DEFAULT_PATHS.definitions
  for (const { path, content } of await load(definitions, ['.md'])) {
    const parsed = splitDefinition(content)
    if (!parsed) {
      fail(path, 'Invalid frontmatter')
      continue
    }
    const { meta, body } = parsed
    result.agents.push({
      name: text(meta.name) || (path.split('/').at(-1) ?? path).replace(/\.md$/i, ''),
      path,
      description: text(meta.description),
      model: text(meta.model) || null,
      tools: names(meta.tools),
      skills: (names(meta.skills) ?? []).map((name) => ({
        name,
        path: result.skills.find((skill) => skill.name === name)?.path ?? null
      })),
      mcpServers: agentServers(meta.mcpServers, result.mcpServers),
      prompt: redactSecrets(body.trim())
    })
  }

  result.instructions = (await load(INSTRUCTION_FILES, ['.md'])).map((file) => file.path)
  return result
}
