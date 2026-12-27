/** OpenSSH match_pattern glob (`*`, `?`); exact case, so callers normalize both sides when they want case-insensitive matching. */
export function sshHostGlobRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
}
