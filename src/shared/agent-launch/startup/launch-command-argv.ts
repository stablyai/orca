import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'

const LEADING_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
// Characters a shell reads as syntax when unquoted; a command holding one is not plain argv.
const UNQUOTED_SYNTAX = /[;&|<>()$`*?~{}!\n]/
// Inside double quotes these still expand (variables, substitutions); single quotes are literal.
const DOUBLE_QUOTED_EXPANSION = /[$`]/

function isPlainLiteralWords(command: string, shell: AgentStartupShell): boolean {
  // cmd expands %VAR% and treats ^ as an escape in any context.
  const cmdSyntax = shell === 'cmd' ? /[%^]/ : null
  let quote: string | null = null
  for (const char of command) {
    if (cmdSyntax?.test(char)) {
      return false
    }
    if (quote) {
      if (char === quote) {
        quote = null
      } else if (quote === '"' && DOUBLE_QUOTED_EXPANSION.test(char)) {
        return false
      }
    } else if (char === "'" || char === '"') {
      quote = char
    } else if (UNQUOTED_SYNTAX.test(char)) {
      return false
    }
  }
  return true
}

/** The command as one program and its arguments, or null when it is a script (operators, expansions, globs, assignments). */
export function launchCommandArgv(command: string, shell: AgentStartupShell): string[] | null {
  const tokenized = tokenizeStartupCommand(command, shell)
  if (
    !tokenized.ok ||
    tokenized.tokens.length === 0 ||
    tokenized.spans.some((span) => span.divergesFromShell) ||
    LEADING_ASSIGNMENT.test(tokenized.tokens[0]) ||
    !isPlainLiteralWords(command, shell)
  ) {
    return null
  }
  return tokenized.tokens
}
