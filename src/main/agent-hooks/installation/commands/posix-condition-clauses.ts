// Pane, hook-root, hook-port, and HOME guards Orca emits, e.g. [ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ].
const CODEX_POSIX_ENV_GUARD_CLAUSE =
  /^(?:\[ -n "(?:\$\{(?:ORCA_PANE_KEY|ORCA_AGENT_PANE|ORCA_AGENT_HOOK_ROOT|ORCA_AGENT_HOOK_PORT|HOME)-\})+" \]|\[ -z "\$\{ORCA_AGENT_HOOK_ROOT-\}" \])$/
const NON_CODEX_POSIX_ENV_GUARD_CLAUSE =
  /^\[ -n "(?:\$\{ORCA_PANE_KEY-\}\$\{ORCA_AGENT_PANE-\}|\$\{HOME-\})" \]$/
const POSIX_SCRIPT_FILE_TEST_PREFIX = /^\[ -[frx] /
// One `[ ... ]` test; quoted operands are whole tokens, so `]` or ` && ` inside a path stays put.
const POSIX_TEST_CLAUSE = /^\[ (?:'[^']*'|"[^"]*"|\\.|[^'"\\\]])* \]/
const POSIX_AND_SEPARATOR = /^[ \t]+&&[ \t]+/

/** Splits `[ a ] && [ b ]` into its test clauses, or null when anything else is present. */
function splitPosixTestConjunction(condition: string): string[] | null {
  const clauses: string[] = []
  let rest = condition.trim()
  for (;;) {
    const clause = rest.match(POSIX_TEST_CLAUSE)
    if (!clause) {
      return null
    }
    clauses.push(clause[0])
    rest = rest.slice(clause[0].length)
    if (!rest) {
      return clauses
    }
    const separator = rest.match(POSIX_AND_SEPARATOR)
    if (!separator) {
      return null
    }
    rest = rest.slice(separator[0].length)
  }
}

const SHELL_METACHAR_PATTERN = /[;&|<>\r\n`]|(?:\$\()/

function unquoteSinglePosixQuotedWord(trimmed: string): string | null {
  if (!trimmed) {
    return null
  }
  let result = ''
  let index = 0
  while (index < trimmed.length) {
    if (trimmed[index] === "'") {
      const closeIdx = trimmed.indexOf("'", index + 1)
      if (closeIdx === -1) {
        return null
      }
      result += trimmed.slice(index + 1, closeIdx)
      index = closeIdx + 1
    } else if (trimmed.startsWith("\\'", index)) {
      result += "'"
      index += 2
    } else if (trimmed.startsWith(`"'"`, index)) {
      result += "'"
      index += 3
    } else if (trimmed.startsWith(`"\\\\"`, index)) {
      result += '\\'
      index += 4
    } else {
      return null
    }
  }
  return result
}

export function unquoteSinglePosixToken(token: string): string | null {
  const trimmed = token.trim()
  const singleQuoted = unquoteSinglePosixQuotedWord(trimmed)
  if (singleQuoted !== null) {
    return singleQuoted
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1)
    if (/["`\r\n]|\$\(/.test(inner)) {
      return null
    }
    return inner
  }
  if (SHELL_METACHAR_PATTERN.test(trimmed) || /\s/.test(trimmed)) {
    return null
  }
  return trimmed
}

/** True when every clause is a guard Orca emits: a pane/HOME check or a test of the managed script. */
export function isOrcaPosixCondition(
  condition: string,
  isManagedScriptPathToken: (token: string) => boolean,
  options: { allowBarePaneKey?: boolean } = {}
): boolean {
  const envClause = options.allowBarePaneKey
    ? CODEX_POSIX_ENV_GUARD_CLAUSE
    : NON_CODEX_POSIX_ENV_GUARD_CLAUSE
  const clauses = splitPosixTestConjunction(condition)
  return (
    clauses !== null &&
    clauses.every(
      (clause) =>
        envClause.test(clause) ||
        (POSIX_SCRIPT_FILE_TEST_PREFIX.test(clause) &&
          isManagedScriptPathToken(clause.slice('[ -f '.length, -' ]'.length)))
    )
  )
}
