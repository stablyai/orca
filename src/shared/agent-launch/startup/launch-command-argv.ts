import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'

const LEADING_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
// Characters that mean something to a shell when unquoted; a command holding one is not plain argv.
const UNQUOTED_SYNTAX = /[;&|<>()$`*?~{}!\n]/

function hasUnquotedShellSyntax(command: string): boolean {
  let quote: string | null = null
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (quote) {
      if (char === quote) {
        quote = null
      }
    } else if (char === "'" || char === '"') {
      quote = char
    } else if (UNQUOTED_SYNTAX.test(char)) {
      return true
    }
  }
  return false
}

/** The command as one program and its arguments, or null when it is a script (operators, expansions, assignments). */
export function launchCommandArgv(command: string, shell: AgentStartupShell): string[] | null {
  const tokenized = tokenizeStartupCommand(command, shell)
  if (
    !tokenized.ok ||
    tokenized.tokens.length === 0 ||
    tokenized.spans.some((span) => span.divergesFromShell) ||
    LEADING_ASSIGNMENT.test(tokenized.tokens[0]) ||
    hasUnquotedShellSyntax(command)
  ) {
    return null
  }
  return tokenized.tokens
}
