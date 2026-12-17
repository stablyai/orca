import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  getErrorCode,
  gitExecOptions,
  normalizeLocalBranchRef,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

const ONBRANCH_INCLUDE_KEY_REGEXP = '^includeif\\.onbranch:.*\\.path$'

const ONBRANCH_KEY_PREFIX = 'includeif.onbranch:'
const ONBRANCH_KEY_SUFFIX = '.path'
const ONBRANCH_PROBE_TIMEOUT_MS = 5_000
const ASCII_STAR = 0x2a
const ASCII_QUESTION = 0x3f

export type WorktreeCheckoutReuseVerdict = 'allow' | 'mismatch' | 'unverified'

/** Thrown when a detached prepared checkout cannot stand in for a target branch's Git config. */
export class PreparedWorktreeBranchConfigError extends Error {
  constructor(
    branch: string,
    readonly verdict: Exclude<WorktreeCheckoutReuseVerdict, 'allow'>
  ) {
    super(
      verdict === 'mismatch'
        ? `Git includeIf.onbranch config applies to target branch "${branch}".`
        : `Could not verify Git includeIf.onbranch config for target branch "${branch}".`
    )
    this.name = 'PreparedWorktreeBranchConfigError'
  }
}

function matchesSinglePathSegmentBytes(segment: Uint8Array, pattern: Uint8Array): boolean {
  let si = 0
  let pi = 0
  let starPi = -1
  let starSi = 0
  while (si < segment.length) {
    if (pi < pattern.length && (pattern[pi] === ASCII_QUESTION || pattern[pi] === segment[si])) {
      si += 1
      pi += 1
    } else if (pi < pattern.length && pattern[pi] === ASCII_STAR) {
      starPi = pi
      starSi = si
      pi += 1
    } else if (starPi !== -1) {
      pi = starPi + 1
      starSi += 1
      si = starSi
    } else {
      return false
    }
  }
  while (pi < pattern.length && pattern[pi] === ASCII_STAR) {
    pi += 1
  }
  return pi === pattern.length
}

/** Match a branch against Git `includeIf.onbranch` UTF-8 wildmatch rules; fails closed on brackets, escapes, or invalid UTF-8. */
export function matchesGitOnBranchPattern(branch: string, rawPattern: string): boolean {
  const normalizedBranch = normalizeLocalBranchRef(branch)
  if (!normalizedBranch) {
    return true
  }
  if (!rawPattern) {
    return false
  }
  if (rawPattern.includes('[') || rawPattern.includes('\\') || rawPattern.includes('\uFFFD')) {
    return true
  }
  const pattern = rawPattern.endsWith('/') ? `${rawPattern}**` : rawPattern
  const patSegs = pattern.split('/')
  const branchSegs = normalizedBranch.split('/')
  const patBytes = patSegs.map((seg) => Buffer.from(seg, 'utf8'))
  const branchBytes = branchSegs.map((seg) => Buffer.from(seg, 'utf8'))
  const rows = patSegs.length + 1
  const cols = branchSegs.length + 1
  // 0 = unvisited, 1 = false, 2 = true
  const memo = new Uint8Array(rows * cols)

  const match = (pi: number, bi: number): boolean => {
    const cell = pi * cols + bi
    if (memo[cell] !== 0) {
      return memo[cell] === 2
    }
    let result = false
    if (pi === patSegs.length) {
      result = bi === branchSegs.length
    } else if (/^\*{2,}$/.test(patSegs[pi])) {
      // A trailing `**` (including `foo/` -> `foo/**`) requires at least one branch segment.
      result =
        pi === patSegs.length - 1
          ? bi < branchSegs.length
          : match(pi + 1, bi) || (bi < branchSegs.length && match(pi, bi + 1))
    } else if (bi < branchSegs.length) {
      result = matchesSinglePathSegmentBytes(branchBytes[bi], patBytes[pi]) && match(pi + 1, bi + 1)
    }
    memo[cell] = result ? 2 : 1
    return result
  }

  return match(0, 0)
}

function extractOnBranchPatternFromConfigKey(key: string): string | null {
  if (!key.startsWith(ONBRANCH_KEY_PREFIX) || !key.endsWith(ONBRANCH_KEY_SUFFIX)) {
    return null
  }
  return key.slice(ONBRANCH_KEY_PREFIX.length, -ONBRANCH_KEY_SUFFIX.length)
}

function evaluateOnBranchOnlyNulOutput(
  nulOutput: string,
  branch: string
): WorktreeCheckoutReuseVerdict {
  let seenEntry = false
  let matched = false
  for (const entry of nulOutput.split('\0')) {
    if (!entry) {
      continue
    }
    seenEntry = true
    const nl = entry.indexOf('\n')
    const key = nl === -1 ? entry : entry.slice(0, nl)
    const pattern = extractOnBranchPatternFromConfigKey(key)
    if (pattern === null) {
      return 'unverified'
    }
    if (matchesGitOnBranchPattern(branch, pattern)) {
      matched = true
    }
  }
  if (!seenEntry) {
    return 'unverified'
  }
  return matched ? 'mismatch' : 'allow'
}

/** True when any `includeIf.onbranch:<pattern>.path` entry in NUL-delimited `git config` output matches `branch`. */
export function hasMatchingOnBranchIncludeInNulConfig(nulOutput: string, branch: string): boolean {
  for (const entry of nulOutput.split('\0')) {
    if (!entry) {
      continue
    }
    const nl = entry.indexOf('\n')
    const key = nl === -1 ? entry : entry.slice(0, nl)
    const pattern = extractOnBranchPatternFromConfigKey(key)
    if (pattern !== null && matchesGitOnBranchPattern(branch, pattern)) {
      return true
    }
  }
  return false
}

/** Check whether attaching `branch` could load `includeIf.onbranch` config from `cwd`. */
export async function checkWorktreeCheckoutReuseForBranch(
  cwd: string,
  branch: string,
  options: GitWorktreeExecOptions
): Promise<WorktreeCheckoutReuseVerdict> {
  try {
    const { stdout } = await gitExecFileAsync(
      [
        'config',
        '--includes',
        '--null',
        '--name-only',
        '--get-regexp',
        ONBRANCH_INCLUDE_KEY_REGEXP
      ],
      {
        ...gitExecOptions(cwd, options),
        timeout: Math.min(options.timeout ?? ONBRANCH_PROBE_TIMEOUT_MS, ONBRANCH_PROBE_TIMEOUT_MS)
      }
    )
    return evaluateOnBranchOnlyNulOutput(stdout, branch)
  } catch (error) {
    options.signal?.throwIfAborted()
    // Git exits 1 when no includeIf.onbranch key exists; other failures leave reuse unverified.
    return getErrorCode(error) === '1' ? 'allow' : 'unverified'
  }
}
