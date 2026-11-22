import type { ClaudeStructuredSdkOptions } from './structured/launch/claude-structured-launch-resolution'

/** What a stream-json connection spawns, and how. */
export type ClaudeStreamJsonLaunch = {
  /** Orca's resolved user CLI; the SDK falls back to a bundled binary that is not installed. */
  pathToClaudeCodeExecutable: string
  prefixArgs?: readonly string[]
  options: ClaudeStructuredSdkOptions
  cwd: string
  env?: Record<string, string>
  /** Delete these keys after merging inherited and launch env. */
  envToDelete?: readonly string[]
  /** The Command saved in Settings → Agents that this launch runs instead of the stock CLI. */
  customCommand?: string
}

/** The program a connection runs, and the custom Command behind it that a start failure names. */
export function claudeConnectionProgram(
  launch: Pick<
    ClaudeStreamJsonLaunch,
    'pathToClaudeCodeExecutable' | 'prefixArgs' | 'customCommand'
  >
): Pick<ClaudeStreamJsonLaunch, 'pathToClaudeCodeExecutable' | 'prefixArgs' | 'customCommand'> {
  return {
    pathToClaudeCodeExecutable: launch.pathToClaudeCodeExecutable,
    prefixArgs: launch.prefixArgs,
    ...(launch.customCommand ? { customCommand: launch.customCommand } : {})
  }
}
