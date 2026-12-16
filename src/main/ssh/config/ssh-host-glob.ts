import { toWildmatchBytes } from '../../project-groups/gitignore-glob'

/** OpenSSH match_pattern glob (`*`, `?`); exact case, so callers normalize both sides when they want case-insensitive matching. */
export function sshHostGlobRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
}

/** An OpenSSH Host pattern split on `*` once, so testing it against many aliases parses it once. */
export type SshHostGlob = {
  /**
   * The fixed runs between stars, empty middle runs dropped. The first is anchored at the start, the
   * last at the end, and a single run is the whole pattern.
   */
  readonly segments: readonly string[]
  readonly hasQuestionMark: boolean
  /** Total byte length of the fixed runs. */
  readonly minLength: number
}

export function compileSshHostGlob(pattern: string): SshHostGlob {
  // OpenSSH's ? consumes one UTF-8 byte, including within a multibyte alias.
  const parts = toWildmatchBytes(pattern).split('*')
  const segments =
    parts.length <= 2
      ? parts
      : [parts[0], ...parts.slice(1, -1).filter((part) => part !== ''), parts.at(-1) ?? '']
  let minLength = 0
  for (const segment of segments) {
    minLength += segment.length
  }
  return { segments, hasQuestionMark: pattern.includes('?'), minLength }
}

// Why: a backtracking matcher takes seconds on `*a*a*a*...b`. Each run between stars has a fixed
// length, so its leftmost fit is always safe to take: one search per run, no retries.
export function matchesSshHostGlobBytes(text: string, glob: SshHostGlob): boolean {
  const { segments, hasQuestionMark } = glob
  if (text.length < glob.minLength) {
    return false
  }
  const head = segments[0]
  const last = segments.length - 1
  if (last === 0) {
    return text.length === head.length && runMatchesAt(text, head, 0, hasQuestionMark)
  }
  const tail = segments[last]
  if (last === 2 && !hasQuestionMark && !head && !tail) {
    return text.includes(segments[1])
  }
  const end = text.length - tail.length
  if (
    !runMatchesAt(text, head, 0, hasQuestionMark) ||
    !runMatchesAt(text, tail, end, hasQuestionMark)
  ) {
    return false
  }
  let position = head.length
  for (let i = 1; i < last; i++) {
    const run = segments[i]
    const found = hasQuestionMark
      ? findRunWithQuestionMarks(text, run, position, end)
      : text.indexOf(run, position)
    if (found < 0 || found + run.length > end) {
      return false
    }
    position = found + run.length
  }
  return true
}

const QUESTION_MARK = 63

function runMatchesAt(text: string, run: string, at: number, hasQuestionMark: boolean): boolean {
  if (!hasQuestionMark) {
    return text.startsWith(run, at)
  }
  for (let i = 0; i < run.length; i++) {
    const code = run.charCodeAt(i)
    if (code !== QUESTION_MARK && code !== text.charCodeAt(at + i)) {
      return false
    }
  }
  return true
}

function findRunWithQuestionMarks(text: string, run: string, from: number, end: number): number {
  for (let at = from; at + run.length <= end; at++) {
    if (runMatchesAt(text, run, at, true)) {
      return at
    }
  }
  return -1
}
