export type CommandSpec = {
  path: string[]
  aliases?: string[][]
  argumentMode?: 'parsed' | 'passthrough'
  // Prevent typo recovery from suggesting destructive actions for unrelated commands.
  destructive?: boolean
  hidden?: boolean
  summary: string
  usage: string
  allowedFlags: string[]
  // Flag repeatability varies by command, even for the same flag name.
  repeatableFlags?: string[]
  // Per-command overrides of CLI_BOOLEAN_FLAGS, which stays the default: switches here, and flags
  // that take a value here though they are switches elsewhere (sheets --tab <name>).
  booleanFlags?: string[]
  valueFlags?: string[]
  positionalArgs?: string[]
  variadicPositional?: boolean
  examples?: string[]
  notes?: string[]
  // Fixed values shell completion offers for a flag or positional, keyed by its name.
  completionValues?: Record<string, readonly string[]>
  // Takes `--page <browserPageId>`; only the browser spec modules set it.
  browserPageTarget?: boolean
  // Caller flags must match the acting agent session; target flags may name another session.
  identityFlagRoles?: Partial<Record<IdentityFlag, 'caller' | 'target'>>
}

export type IdentityFlag = 'from' | 'terminal'

export function specPaths(spec: CommandSpec): string[][] {
  return spec.aliases ? [spec.path, ...spec.aliases] : [spec.path]
}
