// Splits wrapper prefix tokens from Claude Code's own CLI flags for sign-in and Agent Teams launches.

const CLAUDE_TEAMS_STRIPPED_BOOL_FLAGS = new Set([
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions'
])
const CLAUDE_TEAMS_STRIPPED_VALUE_FLAGS = new Set(['--permission-mode', '--teammate-mode'])

export function isClaudeBinaryToken(token: string, platform: NodeJS.Platform): boolean {
  const parts = platform === 'win32' ? token.split(/[\\/]/) : token.split('/')
  const base = parts.at(-1) ?? ''
  if (platform === 'win32') {
    return base.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '') === 'claude'
  }
  return base === 'claude'
}

/** Keep wrapper prefix tokens (e.g. `hicc run claude`) but drop Claude's own option flags so they never swallow `auth`. */
export function claudeSubcommandPrefixArgs(
  program: string,
  prefixArgs: readonly string[],
  platform: NodeJS.Platform = process.platform
): string[] {
  if (isClaudeBinaryToken(program, platform)) {
    return prefixArgs[0]?.startsWith('-') ? [] : [...prefixArgs]
  }
  for (let index = prefixArgs.length - 1; index >= 0; index -= 1) {
    if (isClaudeBinaryToken(prefixArgs[index]!, platform)) {
      return prefixArgs[index + 1]?.startsWith('-')
        ? prefixArgs.slice(0, index + 1)
        : [...prefixArgs]
    }
  }
  return [...prefixArgs]
}

function stripClaudeTeamsConflictingFlags(args: readonly string[]): string[] {
  const kept: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!
    const eqIndex = token.indexOf('=')
    const flag = eqIndex !== -1 ? token.slice(0, eqIndex) : token
    if (CLAUDE_TEAMS_STRIPPED_BOOL_FLAGS.has(flag)) {
      continue
    }
    if (CLAUDE_TEAMS_STRIPPED_VALUE_FLAGS.has(flag)) {
      if (eqIndex === -1 && index + 1 < args.length && !args[index + 1]!.startsWith('-')) {
        index += 1
      }
      continue
    }
    kept.push(token)
  }
  return kept
}

/** Keep wrapper prefix tokens and ordinary Claude options (e.g. `--model`, `--settings`), but drop permission and teammate-mode flags so Agent Teams' own launch choices govern. */
export function claudeAgentTeamsPrefixArgs(
  program: string,
  prefixArgs: readonly string[],
  platform: NodeJS.Platform = process.platform
): string[] {
  if (isClaudeBinaryToken(program, platform)) {
    return stripClaudeTeamsConflictingFlags(prefixArgs)
  }
  for (let index = prefixArgs.length - 1; index >= 0; index -= 1) {
    if (isClaudeBinaryToken(prefixArgs[index]!, platform)) {
      return [
        ...prefixArgs.slice(0, index + 1),
        ...stripClaudeTeamsConflictingFlags(prefixArgs.slice(index + 1))
      ]
    }
  }
  return [...prefixArgs]
}
