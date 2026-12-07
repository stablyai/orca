import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { parse as parseYaml } from 'yaml'

export const MCP_SKILLS_EXTENSION = 'io.modelcontextprotocol/skills'
const MAX_SKILL_BYTES = 16 * 1024 * 1024
export const MAX_SKILL_MD_BYTES = 256 * 1024
const MAX_FRONTMATTER_CHARS = 32 * 1024

const MAX_SKILL_NAME_LENGTH = 64
const MAX_DESCRIPTION_LENGTH = 1024
const MAX_URI_LENGTH = 2048
const MAX_RESOURCES = 512
const DIGEST = /^sha256:[0-9a-f]{64}$/

export type McpSkillResource = { uri: string; digest: string; size: number }

export type McpSkillEntry = {
  uri: string
  name: string
  description: string
  frontmatter: Record<string, unknown>
  resources: readonly McpSkillResource[] | 'dynamic'
}

export class McpSkillVerificationError extends Error {
  override name = 'McpSkillVerificationError'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

export function stringRecord(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record(value) ?? {}).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : []))
  )
}

function boundedText(value: unknown, maxLength: number): string | null {
  const trimmed = typeof value === 'string' && value.length <= maxLength ? value.trim() : ''
  return trimmed.length > 0 ? trimmed : null
}

function uriOf(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_URI_LENGTH &&
    !/[\s\p{Cc}\p{Cf}<>]/u.test(value)
    ? value
    : null
}

function resourceOf(value: unknown, root: string): McpSkillResource | null {
  const entry = record(value)
  const uri = uriOf(entry?.uri)
  const size = entry?.size
  return uri &&
    isUnderSkillRoot(uri, root) &&
    typeof entry?.digest === 'string' &&
    DIGEST.test(entry.digest) &&
    typeof size === 'number' &&
    Number.isSafeInteger(size) &&
    size >= 0 &&
    size <= MAX_SKILL_BYTES
    ? { uri, digest: entry.digest, size }
    : null
}

function isUnderSkillRoot(resourceUri: string, root: string): boolean {
  const rel = resourceUri.startsWith(root) ? resourceUri.slice(root.length) : ''
  if (!rel || /[\\?#]/.test(rel)) {
    return false
  }
  try {
    const decoded = decodeURIComponent(rel)
    const ok = (s: string) => s !== '' && s !== '.' && s !== '..'
    return !/[\\?#]/.test(decoded) && rel.split('/').every(ok) && decoded.split('/').every(ok)
  } catch {
    return false
  }
}

function resourcesOf(value: unknown, uri: string): McpSkillEntry['resources'] | null {
  if (value === 'dynamic') {
    return 'dynamic'
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_RESOURCES) {
    return null
  }
  const root = uri.slice(0, -'SKILL.md'.length)
  const resources = value.map((item) => resourceOf(item, root))
  // Reject manifests that omit SKILL.md, escape the skill root, or contain invalid entries.
  return resources.every((resource) => resource !== null) &&
    resources.some((resource) => resource.uri === uri)
    ? resources
    : null
}

function skillNameOf(uri: string, frontmatter: Record<string, unknown>): string | null {
  const name = boundedText(frontmatter.name, MAX_SKILL_NAME_LENGTH)
  const segments = uri.split('/')
  return name &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) &&
    segments.at(-1) === 'SKILL.md' &&
    segments.at(-2) === name
    ? name
    : null
}

export function mcpSkillEntryOf(value: unknown): McpSkillEntry | null {
  const entry = record(value)
  const uri = uriOf(entry?.uri)
  const frontmatter = record(entry?.frontmatter)
  if (
    !uri ||
    !frontmatter ||
    Buffer.byteLength(JSON.stringify(frontmatter)) > MAX_FRONTMATTER_CHARS
  ) {
    return null
  }
  const name = skillNameOf(uri, frontmatter)
  const description = boundedText(frontmatter.description, MAX_DESCRIPTION_LENGTH)
  const resources = resourcesOf(entry?.resources, uri)
  return name && description && resources
    ? { uri, name, description, frontmatter, resources }
    : null
}

export function declaresMcpSkills(discovered: unknown): boolean {
  const capabilities = record(record(discovered)?.capabilities)
  const extensions = record(capabilities?.extensions)
  return (
    record(capabilities?.resources) !== null && record(extensions?.[MCP_SKILLS_EXTENSION]) !== null
  )
}

function frontmatterOf(markdown: string): Record<string, unknown> | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown.replace(/^\uFEFF/, ''))
  if (!match) {
    return null
  }
  if (match[1].length > MAX_FRONTMATTER_CHARS) {
    throw new McpSkillVerificationError('its SKILL.md frontmatter exceeds the 32 KiB size limit')
  }
  try {
    return record(parseYaml(match[1]))
  } catch {
    return null
  }
}

export function verifiedSkillMarkdown(entry: McpSkillEntry, bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_SKILL_MD_BYTES) {
    throw new McpSkillVerificationError('its SKILL.md exceeds the 256 KiB size limit')
  }
  if (entry.resources !== 'dynamic') {
    const listed = entry.resources.find((resource) => resource.uri === entry.uri)
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
    if (!listed || listed.size !== bytes.byteLength || listed.digest !== digest) {
      throw new McpSkillVerificationError('its SKILL.md doesn’t match what the server listed')
    }
  }
  const markdown = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  const frontmatter = frontmatterOf(markdown)
  const matches =
    frontmatter !== null &&
    (entry.resources === 'dynamic'
      ? isDeepStrictEqual(frontmatter, entry.frontmatter)
      : boundedText(frontmatter.name, MAX_SKILL_NAME_LENGTH) === entry.name &&
        boundedText(frontmatter.description, MAX_DESCRIPTION_LENGTH) === entry.description)
  if (!matches) {
    throw new McpSkillVerificationError(
      'its SKILL.md frontmatter doesn’t match what the server listed'
    )
  }
  return markdown
}
