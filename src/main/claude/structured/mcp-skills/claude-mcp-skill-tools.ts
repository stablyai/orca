import { asPlainRecord } from '#shared/validation/plain-record'
import { createHmac, randomBytes } from 'node:crypto'
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { assertJsonTextStructureWithinLimits } from '#shared/json-stream/json-text-structure-limit'
import * as E from '../../../mcp-skills/mcp-skill-entries'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { claudeMcpToolIndex, claudeMcpToolName } from '../mcp-apps/claude-mcp-tool-index'

// Compare static configuration within this host without retaining header values in menu metadata.
const hostKey = randomBytes(32)
function skillTarget(config: unknown): string {
  const c = asPlainRecord(config)
  const fields = [c?.type, c?.url, c?.headers ?? {}, c?.oauth ?? {}, c?.headersHelper]
  return createHmac('sha256', hostKey).update(JSON.stringify(fields)).digest('hex')
}

export class SkillServerChanges {
  private readonly pending = new Set<{ server: string }>()
  has = (name: string) => [...this.pending].some((change) => change.server === name)
  begin(server: string) {
    const change = { server }
    this.pending.add(change)
    return () => this.pending.delete(change)
  }
}

export type ListToolSkills = (
  row: McpServerStatus,
  settings: unknown,
  current: () => boolean
) => Promise<ClaudeToolSkills | null>

export type ClaudeToolSkills = {
  target: string
  status: 'listed'
  skills: E.McpSkillEntry[]
  readThroughClaude: (entry: E.McpSkillEntry, signal?: AbortSignal) => Promise<string>
}

// A command refresh can run unattended. A server's read-only hint alone isn't consent.
function allowedListing(settings: unknown, tool: string): boolean {
  const sources = asPlainRecord(settings)?.sources
  return (
    Array.isArray(sources) &&
    sources.some((source) => {
      const row = asPlainRecord(source)
      const allow = asPlainRecord(asPlainRecord(row?.settings)?.permissions)?.allow
      return row?.source === 'userSettings' && Array.isArray(allow) && allow.includes(tool)
    })
  )
}

async function supportsSkillTools(mcp: ClaudeMcpControls, row: McpServerStatus) {
  for (const name of ['list_skills', 'get_skill']) {
    const hints = row.tools?.find((t) => t.name === name)?.annotations
    if (hints?.readOnly !== true || hints.destructive) {
      return false
    }
    const entry = await claudeMcpToolIndex(mcp).lookup(claudeMcpToolName(row.name, name))
    if (entry?.server !== row.name || entry.tool !== name) {
      return false
    }
  }
  return true
}

function textOf(result: unknown, limit: number) {
  const reply = asPlainRecord(result)
  const content = reply?.content
  const block = Array.isArray(content) && content.length === 1 ? asPlainRecord(content[0]) : null
  return !reply?.isError &&
    block?.type === 'text' &&
    typeof block.text === 'string' &&
    Buffer.byteLength(block.text) <= limit
    ? block.text
    : null
}

function parseSkills(text: string): E.McpSkillEntry[] | null {
  assertJsonTextStructureWithinLimits(text, { structuralTokens: 32768, nestingDepth: 16 })
  const skills = asPlainRecord(JSON.parse(text))?.skills
  if (!Array.isArray(skills) || skills.length > 512) {
    return null
  }
  const entries = new Map<string, E.McpSkillEntry>()
  for (const skill of skills) {
    const { name, description } = asPlainRecord(skill) ?? {}
    if (typeof name !== 'string' || typeof description !== 'string') {
      return null
    }
    // Internal identity only. The tool addresses a skill by name and advertises no resource URI.
    const entry = E.mcpSkillEntryOf({
      uri: `skill://tools/${name}/SKILL.md`,
      frontmatter: { name, description },
      resources: 'dynamic'
    })
    if (!entry || entries.has(entry.name)) {
      return null
    }
    entries.set(entry.name, entry)
  }
  return [...entries.values()]
}

export async function listClaudeToolSkills(
  mcp: ClaudeMcpControls,
  row: McpServerStatus,
  settings: unknown,
  currentServer: () => boolean
): Promise<ClaudeToolSkills | null> {
  const server = row.name
  const source = row.source ?? row.scope ?? ''
  const target = skillTarget(row.config)
  const list = claudeMcpToolName(server, 'list_skills')
  if (
    !['user', 'dynamic'].includes(source) ||
    !allowedListing(settings, list) ||
    !(await supportsSkillTools(mcp, row)) ||
    !currentServer()
  ) {
    return null
  }
  const signal = AbortSignal.timeout(15_000)
  const text = textOf(await withTimeout(mcp.callTool(list, {}, signal), 15_000, null), 1024 * 1024)
  const skills = text && parseSkills(text)
  if (!skills) {
    throw new Error('Claude could not list the skills.')
  }
  return {
    status: 'listed',
    target,
    skills,
    async readThroughClaude(entry, signal) {
      const statuses = await claudeMcpToolIndex(mcp).refresh()
      const current = statuses.find((s) => s.name === server)
      if (
        !current ||
        current.status !== 'connected' ||
        (current.source ?? current.scope) !== source ||
        current.config?.type !== 'http' ||
        skillTarget(current.config) !== target ||
        !(await supportsSkillTools(mcp, current)) ||
        !currentServer()
      ) {
        throw new Error('Claude no longer offers the same skill tools.')
      }
      signal?.throwIfAborted()
      const result = await mcp
        .callTool(claudeMcpToolName(server, 'get_skill'), { name: entry.name }, signal)
        .catch(() => null)
      const markdown = textOf(result, E.MAX_SKILL_MD_BYTES)
      if (!markdown) {
        throw new Error('Claude could not read the skill.')
      }
      return E.verifiedSkillMarkdown(entry, Buffer.from(markdown))
    }
  }
}
