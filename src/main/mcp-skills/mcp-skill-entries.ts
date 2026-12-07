// What a Skills-over-MCP server lists (`io.modelcontextprotocol/skills`, SEP-2640), checked before
// anything is shown or loaded: an entry is a label for a SKILL.md the server serves, and its
// manifest is what a read of that file must match. None of it is trusted text.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { parse as parseYaml } from 'yaml'

export const MCP_SKILLS_EXTENSION = 'io.modelcontextprotocol/skills'

const MAX_SKILL_NAME_LENGTH = 64
const MAX_DESCRIPTION_LENGTH = 1024
const MAX_URI_LENGTH = 2048
const MAX_RESOURCES = 512
/** The spec's per-skill limit; one SKILL.md is never larger. */
export const MAX_SKILL_BYTES = 16 * 1024 * 1024
const DIGEST = /^sha256:[0-9a-f]{64}$/

export type McpSkillResource = { uri: string; digest: string; size: number }

export type McpSkillEntry = {
  /** The SKILL.md this entry names; with the server, the skill's identity. */
  uri: string
  name: string
  description: string
  frontmatter: Record<string, unknown>
  /** Every file of the skill, or `dynamic` when the server can't publish digests. */
  resources: readonly McpSkillResource[] | 'dynamic'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** An untrusted JSON value as an object, or null when it isn't one. */
export function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

/** The string members of an untrusted JSON object (env vars, headers); others are dropped. */
export function stringRecord(value: unknown): Record<string, string> {
  const entries = Object.entries(record(value) ?? {})
  return Object.fromEntries(
    entries.flatMap(([key, item]) => (typeof item === 'string' ? [[key, item]] : []))
  )
}

function boundedText(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.trim() && value.length <= maxLength
    ? value.trim()
    : null
}

/** A URI is shown to the model inside a markup block, so it may not hold whitespace, control text or `<`/`>`. */
function uriOf(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_URI_LENGTH &&
    !/[\s\p{Cc}\p{Cf}<>]/u.test(value)
    ? value
    : null
}

function resourceOf(value: unknown): McpSkillResource | null {
  const entry = record(value)
  const uri = uriOf(entry?.uri)
  const size = entry?.size
  return uri &&
    typeof entry?.digest === 'string' &&
    DIGEST.test(entry.digest) &&
    typeof size === 'number' &&
    Number.isSafeInteger(size) &&
    size >= 0 &&
    size <= MAX_SKILL_BYTES
    ? { uri, digest: entry.digest, size }
    : null
}

function resourcesOf(value: unknown, uri: string): McpSkillEntry['resources'] | null {
  if (value === 'dynamic') {
    return 'dynamic'
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_RESOURCES) {
    return null
  }
  const resources = value.map(resourceOf)
  // A manifest that leaves out its SKILL.md, or lists a file it can't describe, can't be checked.
  return resources.every((resource) => resource !== null) &&
    resources.some((resource) => resource.uri === uri)
    ? resources
    : null
}

/** A skill name is the last folder of its SKILL.md and part of a `/server:skill` token. */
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

/** One `skills/list` entry, or null when it can't be offered as a skill. */
export function mcpSkillEntryOf(value: unknown): McpSkillEntry | null {
  const entry = record(value)
  const uri = uriOf(entry?.uri)
  const frontmatter = record(entry?.frontmatter)
  if (!uri || !frontmatter) {
    return null
  }
  const name = skillNameOf(uri, frontmatter)
  const description = boundedText(frontmatter.description, MAX_DESCRIPTION_LENGTH)
  const resources = resourcesOf(entry?.resources, uri)
  return name && description && resources
    ? { uri, name, description, frontmatter, resources }
    : null
}

/** Whether a `server/discover` result declares the skills extension. */
export function declaresMcpSkills(discovered: unknown): boolean {
  const extensions = record(record(record(discovered)?.capabilities)?.extensions)
  return record(extensions?.[MCP_SKILLS_EXTENSION]) !== null
}

export class McpSkillVerificationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'McpSkillVerificationError'
  }
}

function frontmatterOf(markdown: string): Record<string, unknown> | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown.replace(/^﻿/, ''))
  if (!match) {
    return null
  }
  try {
    return record(parseYaml(match[1]))
  } catch {
    return null
  }
}

/**
 * The SKILL.md text, once its bytes match the manifest and its frontmatter matches the entry field by
 * field; the spec forbids using it otherwise. A `dynamic` skill has no digests, so only the size
 * limit and the frontmatter hold.
 */
export function verifiedSkillMarkdown(entry: McpSkillEntry, bytes: Uint8Array): string {
  if (entry.resources === 'dynamic') {
    if (bytes.byteLength > MAX_SKILL_BYTES) {
      throw new McpSkillVerificationError('its SKILL.md is larger than a skill may be')
    }
  } else {
    const listed = entry.resources.find((resource) => resource.uri === entry.uri)
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
    if (!listed || listed.size !== bytes.byteLength || listed.digest !== digest) {
      throw new McpSkillVerificationError('its SKILL.md doesn’t match what the server listed')
    }
  }
  const markdown = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  const frontmatter = frontmatterOf(markdown)
  if (!frontmatter || !isDeepStrictEqual(frontmatter, entry.frontmatter)) {
    throw new McpSkillVerificationError(
      'its SKILL.md frontmatter doesn’t match what the server listed'
    )
  }
  return markdown
}
