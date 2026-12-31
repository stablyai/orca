// Claude Code reports MCP prompts with a trailing ` (MCP)` in descriptor frames (`initialize` /
// `commands_changed`) and as `mcp__<server>__<prompt>` in `system/init` `slash_commands`.
// On `stream-json` input, Claude Code requires either the ` (MCP)` or `mcp__` wire spelling to
// invoke `prompts/get`, while the `/` menu and composer use the whitespace-free `<server>:<prompt>`.
import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'

// Plugins can export hundreds of skills each; the count bounds parsing and per-keystroke picker work.
export const MAX_CLAUDE_COMMANDS = 1024
export const MAX_CLAUDE_COMMAND_NAME_LENGTH = 200
const MAX_DESCRIPTION_LENGTH = 200
const MAX_ARGUMENT_HINT_LENGTH = 100
const ACCOUNT_SKILL_NAMESPACE = 'anthropic-skills:'
const CLAUDE_MCP_PROMPT_SUFFIX = ' (MCP)'
const CLAUDE_MCP_INIT_PREFIX = 'mcp__'
const CLAUDE_AT_REST_MCP_PROMPT = /^([^:\s]+):[^\s\p{Cc}\p{Cf}]+ \(MCP\)$/u

export type ClaudeCommandDetail = Pick<
  AgentSessionSlashCommand,
  'description' | 'argumentHint' | 'builtin'
>

export type ClaudeMcpDescriptorName = {
  /** Normalized slash-menu token without leading `/`, e.g. `hc:check`. */
  name: string
  /** Exact wire command name Claude Code executes, e.g. `hc:check (MCP)`. */
  wireName: string
  /** Matching `system/init` `slash_commands` entry, e.g. `mcp__hc__check`. */
  initName: string
}

export function claudeCommandName(value: unknown): string | undefined {
  const name = typeof value === 'string' ? value.trim() : ''
  return name.length > 0 && name.length <= MAX_CLAUDE_COMMAND_NAME_LENGTH && !/\s/u.test(name)
    ? name
    : undefined
}

export function logClaudeCatalogCut(path: string, kept: number, reported: number): void {
  console.debug('[claude-commands] command catalog cut short', { path, kept, reported })
}

function rowText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string' || value.length > maxLength) {
    return undefined
  }
  const collapsed = value.replace(/\s+/gu, ' ').trim()
  return collapsed.length > 0 && collapsed.length <= maxLength ? collapsed : undefined
}

export function parseClaudeMcpDescriptorName(value: unknown): ClaudeMcpDescriptorName | null {
  if (typeof value !== 'string') {
    return null
  }
  const raw = value.trim()
  if (!raw.endsWith(CLAUDE_MCP_PROMPT_SUFFIX)) {
    return null
  }
  const name = raw.slice(0, -CLAUDE_MCP_PROMPT_SUFFIX.length)
  if (name.length === 0 || name.length > MAX_CLAUDE_COMMAND_NAME_LENGTH || /\s/u.test(name)) {
    return null
  }
  const colon = name.lastIndexOf(':')
  if (colon <= 0 || colon >= name.length - 1) {
    return null
  }
  const server = name.slice(0, colon)
  const prompt = name.slice(colon + 1)
  return { name, wireName: raw, initName: `${CLAUDE_MCP_INIT_PREFIX}${server}__${prompt}` }
}

/** Fallback split for `system/init` `mcp__<server>__<prompt>` before descriptor frames arrive. */
export function parseClaudeMcpInitName(name: string): { name: string; wireName: string } | null {
  if (!name.startsWith(CLAUDE_MCP_INIT_PREFIX)) {
    return null
  }
  const parts = name.slice(CLAUDE_MCP_INIT_PREFIX.length).split('__')
  if (parts.length !== 2) {
    return null
  }
  const [server, prompt] = parts
  if (!server || !prompt || server.includes(':')) {
    return null
  }
  const display = `${server}:${prompt}`
  if (display.length > MAX_CLAUDE_COMMAND_NAME_LENGTH || /\s/u.test(display)) {
    return null
  }
  return { name: display, wireName: name }
}

export type ParsedClaudeDescriptorCatalog = {
  names: string[]
  nonMcpNames: Set<string>
  details: Map<string, ClaudeCommandDetail>
  aliases: Map<string, string>
  wireNames: Map<string, string>
  mcpInitAliases: Map<string, string>
  mcpPromptAliases: Map<string, string>
  mcpNames: Set<string>
}

export function parseClaudeDescriptorCatalog(
  value: unknown,
  promptServers?: ReadonlySet<string>
): ParsedClaudeDescriptorCatalog {
  const names: string[] = []
  const seen = new Set<string>()
  const details = new Map<string, ClaudeCommandDetail>()
  const aliases = new Map<string, string>()
  const unmarked = new Set<string>()
  const nonMcpNames = new Set<string>()
  const wireNames = new Map<string, string>()
  const mcpInitAliases = new Map<string, string>()
  const mcpPromptAliases = new Map<string, string>()
  const mcpNames = new Set<string>()
  if (!Array.isArray(value)) {
    return {
      names,
      nonMcpNames,
      details,
      aliases,
      wireNames,
      mcpInitAliases,
      mcpPromptAliases,
      mcpNames
    }
  }
  for (const entry of value) {
    if (seen.size >= MAX_CLAUDE_COMMANDS) {
      logClaudeCatalogCut('descriptors', seen.size, value.length)
      break
    }
    if (entry === null || typeof entry !== 'object') {
      continue
    }
    // Before the first turn there is no live wire map. Insert the exact spelling Claude executes.
    const atRestPrompt =
      promptServers &&
      typeof entry.name === 'string' &&
      entry.name.length <= MAX_CLAUDE_COMMAND_NAME_LENGTH
        ? CLAUDE_AT_REST_MCP_PROMPT.exec(entry.name)
        : null
    const plain =
      atRestPrompt && promptServers?.has(atRestPrompt[1])
        ? entry.name
        : claudeCommandName(entry.name)
    const mcp =
      plain === undefined && promptServers === undefined
        ? parseClaudeMcpDescriptorName(entry.name)
        : null
    const name = plain ?? mcp?.name
    if (name === undefined) {
      continue
    }
    if (!seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
    if (mcp) {
      if (nonMcpNames.has(name)) {
        continue
      }
      wireNames.set(name, mcp.wireName)
      mcpInitAliases.set(mcp.initName, name)
      mcpPromptAliases.set(name, mcp.initName)
      mcpNames.add(name)
    } else {
      nonMcpNames.add(name)
      if (mcpNames.delete(name)) {
        wireNames.delete(name)
        mcpPromptAliases.delete(name)
        details.delete(name)
        for (const [initName, mapped] of mcpInitAliases) {
          if (mapped === name) {
            mcpInitAliases.delete(initName)
          }
        }
      }
      if (entry.builtin !== true) {
        unmarked.add(name)
        for (const alias of Array.isArray(entry.aliases) ? entry.aliases : []) {
          if (typeof alias === 'string') {
            aliases.set(alias, name)
          }
        }
      }
    }
    const previous = details.get(name)
    const description = previous?.description ?? rowText(entry.description, MAX_DESCRIPTION_LENGTH)
    const argumentHint =
      previous?.argumentHint ?? rowText(entry.argumentHint, MAX_ARGUMENT_HINT_LENGTH)
    if (description === undefined && argumentHint === undefined) {
      continue
    }
    details.set(name, {
      ...(description === undefined ? {} : { description }),
      ...(argumentHint === undefined ? {} : { argumentHint })
    })
  }
  // A user skill named like a built-in arrives unmarked, so any unmarked namesake withholds the flag.
  for (const name of names) {
    if (!unmarked.has(name) && !mcpNames.has(name)) {
      details.set(name, { ...details.get(name), builtin: true })
    }
  }
  return {
    names,
    nonMcpNames,
    details,
    aliases,
    wireNames,
    mcpInitAliases,
    mcpPromptAliases,
    mcpNames
  }
}

// Stream init spells a skill by its folder, a claude.ai account skill `anthropic-skills:<name>`,
// and an MCP prompt `mcp__<server>__<prompt>` where descriptors list `<server>:<prompt> (MCP)`.
export function applyClaudeDescriptorSpelling(
  entries: AgentSessionSlashCommand[],
  nonMcpDescriptorNames: ReadonlySet<string>,
  descriptorAliases: ReadonlyMap<string, string>,
  mcpInitAliases: ReadonlyMap<string, string>,
  initWireNames?: Map<string, string>,
  nonMcpInitNames?: Set<string>
): AgentSessionSlashCommand[] {
  let reported: Set<string> | undefined
  const taken = () => (reported ??= new Set(entries.map(({ name }) => name)))
  return entries.map((entry) => {
    if (!nonMcpDescriptorNames.has(entry.name)) {
      const aliased = descriptorAliases.get(entry.name)
      const bare = entry.name.startsWith(ACCOUNT_SKILL_NAMESPACE)
        ? entry.name.slice(ACCOUNT_SKILL_NAMESPACE.length)
        : undefined
      const spelling =
        aliased !== undefined && nonMcpDescriptorNames.has(aliased)
          ? aliased
          : bare !== undefined && nonMcpDescriptorNames.has(bare)
            ? bare
            : undefined
      if (spelling !== undefined && !taken().has(spelling)) {
        taken().add(spelling)
        nonMcpInitNames?.add(spelling)
        return { ...entry, name: spelling }
      }
    }
    const mapped = mcpInitAliases.get(entry.name)
    if (mapped && !nonMcpDescriptorNames.has(entry.name) && !taken().has(mapped)) {
      taken().add(mapped)
      return { ...entry, name: mapped }
    }
    if (entry.kind === 'command' && !nonMcpDescriptorNames.has(entry.name)) {
      const fallback = parseClaudeMcpInitName(entry.name)
      if (fallback && !taken().has(fallback.name) && !nonMcpDescriptorNames.has(fallback.name)) {
        taken().add(fallback.name)
        initWireNames?.set(fallback.name, fallback.wireName)
        return { ...entry, name: fallback.name }
      }
    }
    nonMcpInitNames?.add(entry.name)
    return entry
  })
}

/** Reconciles streamed name-only entries against late initialize descriptors without resurrecting
 *  omitted rows; colliding MCP prompt partners are appended after existing rows so capacity caps
 *  never displace previously admitted commands. */
export function reconcileClaudeAdoptedEntries(
  entries: AgentSessionSlashCommand[],
  previousInitWireNames: ReadonlyMap<string, string>,
  nonMcpDescriptorNames: ReadonlySet<string>,
  descriptorAliases: ReadonlyMap<string, string>,
  mcpInitAliases: ReadonlyMap<string, string>
): AgentSessionSlashCommand[] {
  const existing = new Set(entries.map((entry) => entry.name))
  const reverted = entries.map((entry) => {
    const rawInitName = previousInitWireNames.get(entry.name)
    const aliased = rawInitName !== undefined ? descriptorAliases.get(rawInitName) : undefined
    const ownedByNonMcp =
      rawInitName !== undefined &&
      (nonMcpDescriptorNames.has(rawInitName) ||
        (aliased !== undefined && nonMcpDescriptorNames.has(aliased)))
    return ownedByNonMcp && !existing.has(rawInitName) ? { ...entry, name: rawInitName } : entry
  })
  const spelled = applyClaudeDescriptorSpelling(
    reverted,
    nonMcpDescriptorNames,
    descriptorAliases,
    mcpInitAliases
  )
  const present = new Set(spelled.map((entry) => entry.name))
  const restored: AgentSessionSlashCommand[] = []
  for (let index = 0; index < spelled.length; index += 1) {
    const entry = spelled[index]
    const mcpPartner = mcpInitAliases.get(reverted[index].name)
    if (mcpPartner !== undefined && entry.name !== mcpPartner && !present.has(mcpPartner)) {
      present.add(mcpPartner)
      restored.push({ name: mcpPartner, kind: 'command' })
    }
  }
  return restored.length === 0 ? spelled : [...spelled, ...restored]
}

function hasCommandPrefix(text: string, commandName: string): boolean {
  const prefixed = `/${commandName}`
  return (
    text === prefixed || (text.startsWith(prefixed) && /^\s/u.test(text.slice(prefixed.length)))
  )
}

/** True when `text` already starts with the descriptor-style `/<server>:<prompt> (MCP)` wire token. */
function hasClaudeMcpWireSuffix(text: string, token: string): boolean {
  const suffixed = `${token}${CLAUDE_MCP_PROMPT_SUFFIX}`
  return parseClaudeMcpDescriptorName(suffixed) !== null && hasCommandPrefix(text, suffixed)
}

/** Rewrites `/<server>:<prompt>` to Claude's wire spelling when dispatching a slash command. */
export function rewriteClaudeWireCommandText(
  text: string,
  resolveWireName: (name: string) => string | undefined
): string {
  if (!text.startsWith('/')) {
    return text
  }
  const match = /^\/(\S+)([\s\S]*)$/.exec(text)
  if (!match) {
    return text
  }
  const [, token, rest] = match
  // Preserve either valid MCP wire spelling regardless of which form the catalog currently stores.
  if (hasClaudeMcpWireSuffix(text, token) || parseClaudeMcpInitName(token) !== null) {
    return text
  }
  const wireName = resolveWireName(token)
  if (!wireName || wireName === token || hasCommandPrefix(text, wireName)) {
    return text
  }
  return `/${wireName}${rest}`
}
