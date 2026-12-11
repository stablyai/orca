/** Git parses booleans like `git_parse_maybe_bool`: words, decimal/hex integers, and k/m/g units. */
function parseGitConfigBooleanNumber(normalized: string): number | null {
  const match = /^([+-]?)(0x[0-9a-f]+|\d+)([kmg])?$/.exec(normalized)
  if (!match) {
    return null
  }
  const magnitude = match[2].startsWith('0x')
    ? Number.parseInt(match[2].slice(2), 16)
    : Number(match[2])
  const exponent = match[3] === 'k' ? 1 : match[3] === 'm' ? 2 : match[3] === 'g' ? 3 : 0
  const signed = (match[1] === '-' ? -magnitude : magnitude) * 1024 ** exponent
  return Number.isFinite(signed) ? signed : null
}

/** Git's boolean true spellings; a missing key reads as false. */
export function isGitConfigTrue(value: string | undefined): boolean {
  if (value === undefined) {
    return false
  }
  const normalized = value.trim().toLowerCase()
  return (
    ['yes', 'true', 'on'].includes(normalized) ||
    (parseGitConfigBooleanNumber(normalized) ?? 0) !== 0
  )
}

/** Git's boolean false spellings; a missing key is false. */
export function isGitConfigFalse(value: string | undefined): boolean {
  if (value === undefined) {
    return false
  }
  const normalized = value.trim().toLowerCase()
  return (
    ['no', 'false', 'off'].includes(normalized) || parseGitConfigBooleanNumber(normalized) === 0
  )
}
