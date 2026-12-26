import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import {
  applyClaudeDescriptorSpelling,
  claudeCommandName,
  logClaudeCatalogCut,
  MAX_CLAUDE_COMMANDS,
  parseClaudeDescriptorCatalog,
  reconcileClaudeAdoptedEntries,
  type ClaudeCommandDetail
} from './claude-slash-command-descriptors'

// Stream init carries name arrays; control initialization and reloads carry descriptors.
// The old count bound; these rows are always kept so no catalog shows fewer rows than before.
const ALWAYS_KEPT_COMMANDS = 512
// Subscribe snapshots and frames carry the list beside a history page and queue, so rows past
// ALWAYS_KEPT_COMMANDS stop once serialized rows pass the room a desktop or phone frame leaves.
const MAX_COMMANDS_JSON_BYTES = 512 * 1024

function names(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  for (const entry of value) {
    if (seen.size >= MAX_CLAUDE_COMMANDS) {
      logClaudeCatalogCut('names', seen.size, value.length)
      break
    }
    const name = claudeCommandName(entry)
    if (name !== undefined) {
      seen.add(name)
    }
  }
  return [...seen]
}

function carriesCommandCatalog(message: Record<string, unknown>): boolean {
  return (
    message.type === 'system' &&
    (message.subtype === 'init' || message.subtype === 'commands_changed') &&
    Array.isArray(message.slash_commands)
  )
}

// Chat also runs terminal-only commands; filtering them makes the menu change after a turn.
export function readClaudeSlashCommands(
  message: Record<string, unknown>
): AgentSessionSlashCommand[] {
  const skills = new Set(names(message.skills))
  return names(message.slash_commands).map((name) => ({
    name,
    kind: skills.has(name) ? ('skill' as const) : ('command' as const)
  }))
}

function sameStringMap(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const [key, value] of a) {
    if (b.get(key) !== value) {
      return false
    }
  }
  return true
}

function initializationCommands(initialization: unknown): unknown[] | undefined {
  return initialization !== null &&
    typeof initialization === 'object' &&
    'commands' in initialization &&
    Array.isArray(initialization.commands)
    ? initialization.commands
    : undefined
}

export class ClaudeSlashCommandCatalog {
  private entries: AgentSessionSlashCommand[] | undefined
  private hasSkillClassification = false
  private launchCwd: string | undefined
  private commandNames = new Set<string>()
  private descriptorNames = new Set<string>()
  private nonMcpDescriptorNames = new Set<string>()
  private details = new Map<string, ClaudeCommandDetail>()
  private descriptorAliases = new Map<string, string>()
  private wireNames = new Map<string, string>()
  private initWireNames = new Map<string, string>()
  private mcpInitAliases = new Map<string, string>()
  private descriptorMcpPromptAliases = new Map<string, string>()
  private mcpNames = new Set<string>()
  private nonMcpInitNames = new Set<string>()
  private cachedMcpPromptAliases: ReadonlyMap<string, string> | undefined
  private hasDescriptors = false

  constructor(
    initMessage?: Record<string, unknown>,
    initialization?: unknown,
    promptServers?: ReadonlySet<string>
  ) {
    // SessionStart can prove acquisition before the first stream init exists.
    const commands = initializationCommands(initialization)
    if (commands) {
      this.entries = this.describe(
        this.applyDescriptors(commands, { promptServers }).map((name) => ({
          name,
          kind: 'command',
          kindUnspecified: true
        }))
      )
    }
    if (initMessage) {
      this.observe(initMessage)
    }
  }

  get commands(): AgentSessionSlashCommand[] | undefined {
    return this.entries
  }

  /** Descriptors list a user command or skill under `name`, which Claude runs instead of a built-in
   *  of that name. Name-only frames carry no builtin flag, so they never prove one. */
  hasUserCommand(name: string): boolean {
    return (
      this.descriptorNames.has(name) &&
      this.entries?.some((entry) => entry.name === name && entry.builtin !== true) === true
    )
  }

  /** Wire spelling Claude Code expects for a normalized slash command (e.g. MCP prompts). */
  wireCommand(name: string): string | undefined {
    if (this.nonMcpInitNames.has(name)) {
      return undefined
    }
    const wire = this.wireNames.get(name) ?? this.initWireNames.get(name)
    return wire !== undefined && this.entries?.some((entry) => entry.name === name)
      ? wire
      : undefined
  }

  private computeMcpPromptAliases(
    entries: readonly AgentSessionSlashCommand[] | undefined
  ): Map<string, string> {
    const aliases = new Map<string, string>()
    for (const entry of entries ?? []) {
      if (this.nonMcpInitNames.has(entry.name)) {
        continue
      }
      const alias =
        this.descriptorMcpPromptAliases.get(entry.name) ?? this.initWireNames.get(entry.name)
      if (alias !== undefined) {
        aliases.set(entry.name, alias)
      }
    }
    return aliases
  }

  /** Normalized CLI MCP prompt names mapped to their whitespace-free `mcp__<server>__<prompt>` wire alias. */
  get mcpPromptAliases(): ReadonlyMap<string, string> {
    return (this.cachedMcpPromptAliases ??= this.computeMcpPromptAliases(this.entries))
  }

  /** Initialize can land after a streamed catalog; it respells those rows to descriptor names,
   *  restores descriptor rows collapsed into a colliding init name, and attaches copy unless
   *  descriptors already ran. */
  adoptInitialization(initialization: unknown): void {
    const commands = initializationCommands(initialization)
    if (!commands || this.hasDescriptors || this.entries === undefined) {
      return
    }
    const previousInitWireNames = new Map(this.initWireNames)
    this.applyDescriptors(commands, { preserveInitWireNames: true })
    this.entries = this.describe(
      reconcileClaudeAdoptedEntries(
        this.entries,
        previousInitWireNames,
        this.nonMcpDescriptorNames,
        this.descriptorAliases,
        this.mcpInitAliases
      )
    )
    this.commandNames = new Set(
      this.entries
        .filter((entry) => entry.kind === 'command' && !entry.kindUnspecified)
        .map((entry) => entry.name)
    )
    this.cachedMcpPromptAliases = undefined
  }

  private applyDescriptors(
    commands: unknown,
    {
      preserveInitWireNames = false,
      promptServers
    }: { preserveInitWireNames?: boolean; promptServers?: ReadonlySet<string> } = {}
  ): string[] {
    const catalog = parseClaudeDescriptorCatalog(commands, promptServers)
    this.hasDescriptors = true
    this.details = catalog.details
    this.descriptorAliases = catalog.aliases
    this.descriptorNames = new Set(catalog.names)
    this.nonMcpDescriptorNames = catalog.nonMcpNames
    this.wireNames = catalog.wireNames
    this.mcpInitAliases = catalog.mcpInitAliases
    this.descriptorMcpPromptAliases = catalog.mcpPromptAliases
    this.mcpNames = catalog.mcpNames
    if (preserveInitWireNames) {
      for (const [name, rawInitName] of this.initWireNames) {
        const aliased = this.descriptorAliases.get(rawInitName)
        if (
          this.wireNames.has(name) ||
          this.nonMcpInitNames.has(name) ||
          this.nonMcpDescriptorNames.has(name) ||
          this.nonMcpDescriptorNames.has(rawInitName) ||
          (aliased !== undefined && this.nonMcpDescriptorNames.has(aliased))
        ) {
          this.initWireNames.delete(name)
        }
      }
    } else {
      this.initWireNames.clear()
      this.nonMcpInitNames.clear()
    }
    this.cachedMcpPromptAliases = undefined
    return catalog.names
  }

  // skills follows cwd after cd; slash_commands remains session-wide, so preserve launch-folder kinds.
  private classify(message: Record<string, unknown>): AgentSessionSlashCommand[] {
    const reported = readClaudeSlashCommands(message)
    const cwd = typeof message.cwd === 'string' ? message.cwd : undefined
    this.launchCwd ??= cwd
    const initWireNames = new Map<string, string>()
    const nonMcpInitNames = new Set<string>()
    const spelled = applyClaudeDescriptorSpelling(
      reported,
      this.nonMcpDescriptorNames,
      this.descriptorAliases,
      this.mcpInitAliases,
      initWireNames,
      nonMcpInitNames
    )
    this.initWireNames = initWireNames
    this.nonMcpInitNames = nonMcpInitNames
    this.cachedMcpPromptAliases = undefined
    return cwd === undefined || cwd === this.launchCwd ? spelled : this.withLaunchKinds(spelled)
  }

  private withLaunchKinds(reported: AgentSessionSlashCommand[]): AgentSessionSlashCommand[] {
    const known = new Map(
      (this.entries ?? [])
        .filter((entry) => !entry.kindUnspecified)
        .map((entry) => [entry.name, entry.kind])
    )
    return reported.map((entry) => ({ ...entry, kind: known.get(entry.name) ?? entry.kind }))
  }

  // Name-only frames do not repeat descriptor text; a name reclassified as a skill is no longer built-in.
  private describe(entries: AgentSessionSlashCommand[]): AgentSessionSlashCommand[] {
    const described: AgentSessionSlashCommand[] = []
    let bytes = 2
    for (const entry of entries) {
      if (described.length >= MAX_CLAUDE_COMMANDS) {
        logClaudeCatalogCut('reconciled', described.length, entries.length)
        break
      }
      const { builtin, ...detail }: ClaudeCommandDetail =
        this.nonMcpInitNames.has(entry.name) && this.mcpNames.has(entry.name)
          ? {}
          : (this.details.get(entry.name) ?? {})
      const row = {
        ...entry,
        ...detail,
        ...(builtin && entry.kind === 'command' ? { builtin } : {})
      }
      bytes += Buffer.byteLength(JSON.stringify(row), 'utf8') + 1
      if (described.length >= ALWAYS_KEPT_COMMANDS && bytes > MAX_COMMANDS_JSON_BYTES) {
        logClaudeCatalogCut('bytes', described.length, entries.length)
        break
      }
      described.push(row)
    }
    return described
  }

  observe(message: Record<string, unknown>): boolean {
    const isCatalogNames = carriesCommandCatalog(message)
    const isDescriptorUpdate =
      !isCatalogNames &&
      message.type === 'system' &&
      message.subtype === 'commands_changed' &&
      Array.isArray(message.commands)
    if (!isCatalogNames && !isDescriptorUpdate) {
      return false
    }
    const previousAliases = this.mcpPromptAliases
    let next: AgentSessionSlashCommand[]
    if (isCatalogNames) {
      this.hasSkillClassification = true
      next = this.describe(this.classify(message))
      this.commandNames = new Set(
        next.filter((entry) => entry.kind === 'command').map((entry) => entry.name)
      )
    } else {
      next = this.describe(
        this.applyDescriptors(message.commands).map((name) =>
          this.hasSkillClassification
            ? {
                name,
                kind: this.commandNames.has(name) || this.mcpNames.has(name) ? 'command' : 'skill'
              }
            : { name, kind: 'command', kindUnspecified: true }
        )
      )
    }
    const nextAliases = this.computeMcpPromptAliases(next)
    if (
      this.entries !== undefined &&
      next.length === this.entries.length &&
      next.every(
        (entry, index) =>
          entry.name === this.entries?.[index]?.name &&
          entry.kind === this.entries?.[index]?.kind &&
          entry.kindUnspecified === this.entries?.[index]?.kindUnspecified &&
          entry.description === this.entries?.[index]?.description &&
          entry.argumentHint === this.entries?.[index]?.argumentHint &&
          entry.builtin === this.entries?.[index]?.builtin
      ) &&
      sameStringMap(previousAliases, nextAliases)
    ) {
      this.cachedMcpPromptAliases = previousAliases
      return false
    }
    this.entries = next
    this.cachedMcpPromptAliases = nextAliases
    return true
  }
}
