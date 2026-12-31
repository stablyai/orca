import type { RootHelpRow } from './root-help-row'

export type CommandSpec = {
  path: string[]
  aliases?: string[][]
  // Former paths that still dispatch but stay out of help, agent-context and suggestions.
  retiredPaths?: string[][]
  argumentMode?: 'parsed' | 'passthrough'
  // Prevent typo recovery from suggesting destructive actions for unrelated commands.
  destructive?: boolean
  hidden?: boolean
  summary: string
  // Lists the command in `orca --help`.
  rootHelp?: RootHelpRow
  usage: string
  allowedFlags: string[]
  // Flag repeatability varies by command, even for the same flag name.
  repeatableFlags?: string[]
  // Reject a second occurrence instead of letting it silently replace the command's target.
  singleUseFlags?: string[]
  // Keep bare or empty values visible to validation even when a later occurrence has a value.
  preserveMissingValueFlags?: string[]
  // Per-command overrides of CLI_BOOLEAN_FLAGS, which stays the default: switches here, and flags
  // that take a value here though they are switches elsewhere (sheets --tab <name>).
  booleanFlags?: string[]
  valueFlags?: string[]
  positionalArgs?: string[]
  variadicPositional?: boolean
  examples?: string[]
  notes?: string[]
  // Takes `--page <browserPageId>`; only the browser spec modules set it.
  browserPageTarget?: boolean
  // Caller flags must match the acting agent session; target flags may name another session.
  identityFlagRoles?: Partial<Record<IdentityFlag, 'caller' | 'target'>>
}

export type IdentityFlag = 'from' | 'terminal'

export function specPaths(spec: CommandSpec): string[][] {
  return [spec.path, ...(spec.aliases ?? []), ...(spec.retiredPaths ?? [])]
}
